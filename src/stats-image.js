const { createCanvas, GlobalFonts, loadImage } = require("@napi-rs/canvas");

// Try to register a system font as "UI" so the rest of the file can use one name.
// On Debian-slim we install fonts-dejavu-core; @napi-rs/canvas reads system font dirs.
try {
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "UI Bold");
  GlobalFonts.registerFromPath("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "UI");
} catch {
  // Local dev / different platform — fall back to whatever Skia finds.
}

const PALETTE = {
  // Legacy tokens — still used by renderVoice30d / renderPlaying.
  bg: "#1e1f22",
  panel: "#2b2d31",
  panel2: "#232428",
  border: "#1f2024",
  text: "#dbdee1",
  muted: "#949ba4",
  dim: "#80848e",
  accent: "#5865f2",
  legacyGreen: "#23a55a",
  yellow: "#fee75c",
  red: "#f23f42",
  voice: "#43a25a",
  // Rank colors — used by both legacy and redesigned renderers.
  gold: "#e5b25d",
  silver: "#b3b9c5",
  bronze: "#c47e58",
  // New tokens for the redesigned renderUsersDefault.
  bgGradFrom: "#7a4e62",
  bgGradTo: "#4d5f7a",
  usersText: "#ece6f0",
  usersMuted: "#a39cb0",
  usersDim: "#6e6878",
  usersPanel: "#1d1c25",
  usersPanelPrimary: "#251c26",
  usersBorder: "#2a2735",
  pink: "#ffa6c9",
  pinkGhost: "rgba(255, 166, 201, 0.08)",
  pinkBorder: "rgba(255, 166, 201, 0.45)",
  blue: "#9ec5ff",
  green: "#b8e3a1",
};

const PADDING = 20;
const GAP = 12;
const WIDTH = 720;
const RADIUS = 8;
const ICON_SIZE = 18;

// Density multiplier for renderUsersDefault. Discord caps embed image *display*
// width around 550-600px on desktop, so we render at 2x source and let the
// downscale yield sharper text on HiDPI displays.
const SCALE = 2;

// In-memory icon cache keyed by Discord role.icon hash. Hashes change when an
// admin uploads a new icon, so cached entries are valid until that happens.
const iconCache = new Map();

async function loadRoleIconCached(role) {
  if (!role || !role.icon) return null;
  const key = role.icon;
  if (iconCache.has(key)) return iconCache.get(key);
  const url = role.iconURL({ size: 64, extension: "png" });
  if (!url) return null;
  try {
    const img = await loadImage(url);
    iconCache.set(key, img);
    return img;
  } catch (err) {
    console.warn(`[stats] could not load role icon for "${role.name}": ${err.message}`);
    iconCache.set(key, null);
    return null;
  }
}

// In-memory user-avatar cache keyed by the resolved URL. The URL contains the
// avatar hash (or default-avatar index), so a user changing their picture
// naturally produces a new URL and misses the cache. Failures cache `null`
// so we don't retry a broken CDN URL on every render.
const userAvatarCache = new Map();

async function loadUserAvatarCached(guild, userId) {
  if (!guild || !userId) return null;
  const member = guild.members?.cache?.get(userId) || null;
  let url = null;
  if (member && typeof member.displayAvatarURL === "function") {
    url = member.displayAvatarURL({ extension: "png", size: 64, forceStatic: true });
  }
  if (!url) return null;
  if (userAvatarCache.has(url)) return userAvatarCache.get(url);
  try {
    const img = await loadImage(url);
    userAvatarCache.set(url, img);
    return img;
  } catch (err) {
    console.warn(`[stats] could not load avatar for user ${userId}: ${err.message}`);
    userAvatarCache.set(url, null);
    return null;
  }
}

// Single time formatter used everywhere in the dashboards. Minute-based for
// short spans, h+m for medium, d+h for long. Drops zero suffixes ("8h" not
// "8h 0m") so the output stays compact.
function fmtTime(min) {
  if (min <= 0) return "0m";
  if (min < 1) return "<1m";
  const m = Math.round(min);
  if (m < 60) return `${m}m`;
  const days = Math.floor(m / 1440);
  const hours = Math.floor((m % 1440) / 60);
  const minutes = m % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawPanel(ctx, x, y, w, h, fill = PALETTE.panel2) {
  ctx.fillStyle = fill;
  roundRect(ctx, x, y, w, h, RADIUS);
  ctx.fill();
}

function drawText(ctx, text, x, y, opts = {}) {
  ctx.fillStyle = opts.color || PALETTE.text;
  ctx.font = `${opts.weight || ""} ${opts.size || 14}px ${opts.weight === "bold" ? "UI Bold" : "UI"}`;
  ctx.textAlign = opts.align || "left";
  ctx.textBaseline = opts.baseline || "alphabetic";
  ctx.fillText(text, x, y);
}

function truncate(ctx, text, maxWidth, font) {
  ctx.font = font;
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo) + ellipsis;
}

function rankLabel(i) {
  if (i === 0) return { text: "1", color: PALETTE.gold };
  if (i === 1) return { text: "2", color: PALETTE.silver };
  if (i === 2) return { text: "3", color: PALETTE.bronze };
  return { text: String(i + 1), color: PALETTE.dim };
}

function drawHeader(ctx, x, y, w, title, subtitle, accent = PALETTE.accent) {
  const h = 60;
  drawPanel(ctx, x, y, w, h, PALETTE.panel);
  ctx.fillStyle = accent;
  roundRect(ctx, x, y, 4, h, 2);
  ctx.fill();
  drawText(ctx, title, x + 18, y + 26, { size: 18, weight: "bold", color: PALETTE.text });
  if (subtitle) drawText(ctx, subtitle, x + 18, y + 47, { size: 12, color: PALETTE.muted });
  return h;
}

function drawBigStat(ctx, x, y, w, h, label, value, sub, accent = PALETTE.accent) {
  drawPanel(ctx, x, y, w, h);
  drawText(ctx, label.toUpperCase(), x + 14, y + 22, { size: 11, weight: "bold", color: PALETTE.muted });
  drawText(ctx, value, x + 14, y + 56, { size: 28, weight: "bold", color: accent });
  if (sub) drawText(ctx, sub, x + 14, y + 78, { size: 12, color: PALETTE.muted });
}

function drawTriStat(ctx, x, y, w, h, title, items) {
  drawPanel(ctx, x, y, w, h);
  drawText(ctx, title.toUpperCase(), x + 14, y + 22, { size: 11, weight: "bold", color: PALETTE.muted });
  const colW = (w - 28) / items.length;
  items.forEach((it, i) => {
    const cx = x + 14 + colW * i;
    drawText(ctx, it.label, cx, y + 48, { size: 12, weight: "bold", color: PALETTE.text });
    drawText(ctx, it.value, cx, y + 70, { size: 14, color: it.color || PALETTE.text });
  });
}

function fillBackground(ctx, w, h) {
  ctx.fillStyle = PALETTE.bg;
  ctx.fillRect(0, 0, w, h);
}

// Diagonal pink-to-blue gradient background for the redesigned !stats image.
// Endpoints from PALETTE.bgGradFrom / bgGradTo. Draws across the entire canvas.
function drawCanvasBackground(ctx, w, h) {
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, PALETTE.bgGradFrom);
  grad.addColorStop(1, PALETTE.bgGradTo);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

const LIVE_SECTIONS = [
  { key: "playing",   title: "Playing",   emoji: "🎮" },
  { key: "voice",     title: "Voice",     emoji: "🎤" },
  { key: "listening", title: "Listening", emoji: "🎵" },
  { key: "watching",  title: "Watching",  emoji: "📺" },
  { key: "other",     title: "Other",     emoji: "🟣" },
];

const INK = "#f3f6ff";
const MUTED = "#adb9d1";
const MINT = "#65efd1";
const LILAC = "#c1abff";
const BOARD_WIDTH = 800;

function label(ctx, value, x, y, width, size, color = INK, align = "left", bold = true) {
  const font = bold ? `bold ${size}px "UI Bold"` : `${size}px UI`;
  const text = truncate(ctx, String(value), width, font);
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.textAlign = align;
  ctx.fillText(text, x, y);
}

function box(ctx, x, y, w, h, color, radius = 8) {
  ctx.fillStyle = color;
  roundRect(ctx, x, y, w, h, radius);
  ctx.fill();
}

function board(height, guildName, title, status, accent) {
  const canvas = createCanvas(BOARD_WIDTH * SCALE, height * SCALE);
  const ctx = canvas.getContext("2d");
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = "#0c1020";
  ctx.fillRect(0, 0, BOARD_WIDTH, height);
  const wash = ctx.createLinearGradient(0, 0, BOARD_WIDTH, 0);
  wash.addColorStop(0, accent + "22");
  wash.addColorStop(1, "#6045c122");
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, BOARD_WIDTH, 94);
  // A sound wave separates the title from the live count or tracking period.
  for (let i = 0; i < 33; i++) {
    const h = 4 + 48 * Math.sin(i * Math.PI / 32) ** 2 * Math.abs(Math.cos(i * 0.51));
    box(ctx, 310 + i * 6, 47 - h / 2, 3, h, accent + "94", 1.5);
  }
  label(ctx, guildName || "WAV", 26, 26, 270, 15, accent);
  label(ctx, title, 24, 61, 280, 30);
  label(ctx, status, 774, 47, 254, 19, accent, "right");
  return { canvas, ctx };
}

function portrait(ctx, image, name, x, y, color) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 16, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = "#343e5b";
  ctx.fillRect(x - 16, y - 16, 32, 32);
  if (image) ctx.drawImage(image, x - 16, y - 16, 32, 32);
  else label(ctx, Array.from(name || "?")[0].toUpperCase(), x, y, 28, 15, color, "center");
  ctx.restore();
}

async function renderUsersDefault({ guildName, members, guild }) {
  const rows = members.slice(0, 15);
  const avatars = await Promise.all(rows.map(r => loadUserAvatarCached(guild, r.userId)));
  const { canvas, ctx } = board(154 + Math.max(1, rows.length) * 46,
    guildName, "Voice rankings", "Current 30-day cycle", LILAC);
  label(ctx, "#", 49, 117, 32, 14, MUTED, "center");
  label(ctx, "MEMBER", 112, 117, 190, 14, MUTED);
  label(ctx, "TOP GAME", 326, 117, 190, 14, MUTED);
  label(ctx, "GAME TOTAL", 631, 117, 120, 14, LILAC, "right");
  label(ctx, "VOICE", 758, 117, 110, 14, MINT, "right");
  if (!rows.length) label(ctx, "No activity recorded this cycle.", 32, 161, 730, 18, MUTED);
  rows.forEach((row, i) => {
    const y = 161 + i * 46;
    const rankColor = [PALETTE.gold, PALETTE.silver, PALETTE.bronze][i] || MUTED;
    box(ctx, 20, y - 21, 760, 42, i === 0 ? "#302941" : "#181f33");
    label(ctx, i + 1, 49, y, 34, 17, rankColor, "center");
    portrait(ctx, avatars[i], row.displayName, 87, y, LILAC);
    label(ctx, row.displayName, 112, y, 200, 17);
    label(ctx, row.topGame?.key || "—", 326, y, 186, 16, MUTED, "left", false);
    label(ctx, fmtTime(row.gameMinutes), 631, y, 108, 17, LILAC, "right");
    label(ctx, fmtTime(row.voiceMinutes), 758, y, 116, 18, MINT, "right");
    if (row.voiceMinutes > 0) {
      box(ctx, 758 - 102 * row.voiceMinutes / rows[0].voiceMinutes, y + 15,
        102 * row.voiceMinutes / rows[0].voiceMinutes, 2, MINT, 0);
    }
  });
  return canvas.toBuffer("image/jpeg");
}

async function renderLiveActivity({ guildName, totalActive, sections = [] }) {
  // Keep the snapshot's VIP and participant ordering within each group.
  const groups = sections.filter(s => s.rows.length)
    .sort((a, b) => Number(b.key === "voice") - Number(a.key === "voice"));
  const body = groups.reduce((h, s) => h + 44 + s.rows.length * 48, 0);
  const { canvas, ctx } = board(112 + (body || 66), guildName,
    "Live activity", `${totalActive ?? 0} active now`, MINT);
  let y = 94;
  if (!body) label(ctx, "No active sessions right now.", 28, 135, 740, 18, MUTED);
  for (const group of groups) {
    const playing = group.key === "playing";
    const color = group.key === "voice" ? MINT : playing ? LILAC : "#ffbb91";
    label(ctx, group.title.toUpperCase(), 32, y + 24, 235, 16, color);
    label(ctx, "People", 305, y + 24, 76, 14, MUTED, "center");
    label(ctx, playing ? "Combined player time" : "Longest session",
      758, y + 24, 320, 14, MUTED, "right");
    y += 44;
    for (const row of group.rows) {
      const cy = y + 22;
      const names = row.memberNames || [];
      box(ctx, 20, y, 760, 44, "#181f33");
      label(ctx, row.display, 34, cy, 240, 18);
      label(ctx, row.count ?? names.length, 305, cy, 52, 17, color, "center");
      names.slice(0, 3).forEach((name, i) =>
        portrait(ctx, row.avatars?.[i], name, 352 + i * 22, cy, color));
      label(ctx, names.join(", "), 426, cy, 211, 15, MUTED, "left", false);
      label(ctx, row.timeStr || "—", 758, cy, 113, 17, color, "right");
      y += 48;
    }
  }
  return canvas.toBuffer("image/jpeg");
}

// ── /stats voice — top users by 30d voice minutes ─────────────────────
function renderVoice30d({ guildName, totals, members }) {
  const memberRows = members.slice(0, 10);
  const headerH = 60;
  const summaryH = 100;
  const listHeaderH = 44;
  const rowH = 30;
  const listH = listHeaderH + rowH * memberRows.length + 12;
  const height = PADDING * 2 + headerH + GAP + summaryH + GAP + listH;

  const canvas = createCanvas(WIDTH, height);
  const ctx = canvas.getContext("2d");
  fillBackground(ctx, WIDTH, height);

  let y = PADDING;
  drawHeader(ctx, PADDING, y, WIDTH - PADDING * 2, "Top Voice Members — Last 30 Days", guildName, PALETTE.legacyGreen);
  y += headerH + GAP;

  const sumW = WIDTH - PADDING * 2;
  const leftW = Math.floor(sumW * 0.36);
  const rightW = sumW - leftW - GAP;
  drawBigStat(
    ctx, PADDING, y, leftW, summaryH,
    "30d Total VC",
    fmtTime(totals.month),
    `${totals.memberCount} members tracked`,
    PALETTE.legacyGreen,
  );
  drawTriStat(
    ctx, PADDING + leftW + GAP, y, rightW, summaryH,
    "Voice Activity",
    [
      { label: "1d", value: fmtTime(totals.day), color: PALETTE.voice },
      { label: "7d", value: fmtTime(totals.week), color: PALETTE.voice },
      { label: "30d", value: fmtTime(totals.month), color: PALETTE.voice },
    ],
  );
  y += summaryH + GAP;

  drawPanel(ctx, PADDING, y, sumW, listH);
  drawText(ctx, "TOP VOICE MEMBERS", PADDING + 14, y + 26, { size: 11, weight: "bold", color: PALETTE.muted });

  const rankColW = 28;
  const valueColX = PADDING + sumW - 14;
  const valueColW = 90;
  const nameX = PADDING + 14 + rankColW;

  memberRows.forEach((row, i) => {
    const ry = y + listHeaderH + rowH * i + rowH / 2 + 4;
    const rank = rankLabel(i);
    drawText(ctx, rank.text, PADDING + 14, ry, { size: 14, weight: "bold", color: rank.color });
    const nameText = truncate(ctx, row.displayName, 280, "bold 14px UI Bold");
    drawText(ctx, nameText, nameX, ry, { size: 14, weight: "bold" });
    drawText(ctx, `${row.percent}% of total`, valueColX - valueColW - 16, ry, {
      size: 12, color: PALETTE.muted, align: "right",
    });
    drawText(ctx, fmtTime(row.minutes), valueColX, ry, {
      size: 14, weight: "bold", color: PALETTE.voice, align: "right",
    });
  });

  return canvas.toBuffer("image/png");
}

// ── /playing — active game roles + member counts ──────────────────────
async function renderPlaying({ guildName, rows, totalActive, roleByName }) {
  const visibleRows = rows.slice(0, 12);

  // Pre-load role icons in parallel.
  const resolved = await Promise.all(visibleRows.map(async (r) => {
    const role = roleByName?.(r.roleName) || null;
    const icon = await loadRoleIconCached(role);
    return { row: r, icon, role };
  }));

  const headerH = 60;
  const summaryH = 80;
  const listHeaderH = 44;
  const rowH = 36;
  const listH = listHeaderH + rowH * visibleRows.length + 12;
  const height = PADDING * 2 + headerH + GAP + summaryH + GAP + listH;

  const canvas = createCanvas(WIDTH, height);
  const ctx = canvas.getContext("2d");
  fillBackground(ctx, WIDTH, height);

  let y = PADDING;
  drawHeader(ctx, PADDING, y, WIDTH - PADDING * 2, "Currently Playing", guildName, PALETTE.yellow);
  y += headerH + GAP;

  const sumW = WIDTH - PADDING * 2;
  drawPanel(ctx, PADDING, y, sumW, summaryH);
  drawText(ctx, "ACTIVE NOW", PADDING + 14, y + 22, { size: 11, weight: "bold", color: PALETTE.muted });
  drawText(ctx, `${rows.length}`, PADDING + 14, y + 56, { size: 28, weight: "bold", color: PALETTE.yellow });
  drawText(ctx, `${rows.length === 1 ? "game" : "games"} · ${totalActive} ${totalActive === 1 ? "person" : "people"} playing`, PADDING + 50, y + 56, { size: 14, color: PALETTE.text });
  y += summaryH + GAP;

  drawPanel(ctx, PADDING, y, sumW, listH);
  drawText(ctx, "GAMES", PADDING + 14, y + 26, { size: 11, weight: "bold", color: PALETTE.muted });

  const valueColX = PADDING + sumW - 14;
  const iconColX = PADDING + 14;
  const nameX = iconColX + 32;

  resolved.forEach(({ row, icon }, i) => {
    const ry = y + listHeaderH + rowH * i + rowH / 2 + 4;

    if (icon) {
      ctx.save();
      ctx.beginPath();
      const iy = ry - 18 / 2 - 5;
      ctx.arc(iconColX + 12, iy + 12, 12, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(icon, iconColX, iy, 24, 24);
      ctx.restore();
    }

    const nameText = truncate(ctx, row.roleName, 360, "bold 14px UI Bold");
    drawText(ctx, nameText, nameX, ry, { size: 14, weight: "bold" });

    const countLabel = `${row.count} ${row.count === 1 ? "member" : "members"}`;
    drawText(ctx, countLabel, valueColX, ry, {
      size: 14, weight: "bold", color: PALETTE.accent, align: "right",
    });
  });

  return canvas.toBuffer("image/png");
}

module.exports = {
  // Shared drawing helpers (used by src/me-card.js).
  PALETTE,
  SCALE,
  fmtTime,
  roundRect,
  drawText,
  truncate,
  drawCanvasBackground,
  renderUsersDefault,
  renderLiveActivity,
  LIVE_SECTIONS,
  renderVoice30d,
  renderPlaying,
  loadUserAvatarCached,
  __userAvatarCache: userAvatarCache,
};
