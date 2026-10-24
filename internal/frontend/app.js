// commander web renderer — vanilla-JS SPA.
//
// Unary calls hit the Connect endpoints via plain JSON POST. State-attach
// streaming uses Connect's server-streaming wire format (framed JSON over a
// single chunked response). See https://connectrpc.com/docs/protocol/.

const SERVICE = "/commander.v1.Commander";

async function callUnary(method, msg, opts = {}) {
  const resp = await fetch(`${SERVICE}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(msg),
    signal: opts.signal,
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`${method}: ${resp.status} ${text}`);
  }
  return resp.json();
}

// --- Connect server-streaming decoder (framed JSON) -----------------------
// Frame format: 1-byte flags, 4-byte big-endian length, N-byte payload.
// Flags bit 1 (value 2) signals the end-of-stream envelope carrying the
// stream trailer (an object with optional "error").
async function* streamCall(method, msg) {
  // Connect streaming: request body is itself a single envelope
  // [flags=0 | len big-endian u32 | JSON payload].
  const payload = new TextEncoder().encode(JSON.stringify(msg));
  const body = new Uint8Array(5 + payload.length);
  body[0] = 0;
  body[1] = (payload.length >>> 24) & 0xff;
  body[2] = (payload.length >>> 16) & 0xff;
  body[3] = (payload.length >>> 8) & 0xff;
  body[4] = payload.length & 0xff;
  body.set(payload, 5);

  const resp = await fetch(`${SERVICE}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/connect+json" },
    body,
  });
  if (!resp.ok) throw new Error(`${method}: ${resp.status} ${await resp.text()}`);
  const reader = resp.body.getReader();
  let buf = new Uint8Array();
  while (true) {
    const { value, done } = await reader.read();
    if (value) {
      const merged = new Uint8Array(buf.length + value.length);
      merged.set(buf); merged.set(value, buf.length);
      buf = merged;
    }
    while (buf.length >= 5) {
      const flags = buf[0];
      const len = ((buf[1] << 24) | (buf[2] << 16) | (buf[3] << 8) | buf[4]) >>> 0;
      if (buf.length < 5 + len) break;
      const payload = buf.subarray(5, 5 + len);
      buf = buf.subarray(5 + len);
      const text = new TextDecoder().decode(payload);
      if ((flags & 2) !== 0) {
        const trailer = JSON.parse(text || "{}");
        if (trailer.error) throw new Error(trailer.error.message || JSON.stringify(trailer.error));
        return;
      }
      yield JSON.parse(text);
    }
    if (done) return;
  }
}

// --- shared column model (fetched from commander-web /columns.json) -------
// Three real columns: icon (fixed px), NAME (flex, takes remaining width),
// SIZE (fixed 8ch, right-aligned), MODIFIED (fixed 16ch, right-aligned).
// SIZE + MODIFIED never resize — pane resizing flexes NAME only.
let COLUMNS = [
  { id: "icon",  title: "",         minWidth: 24,  align: "center", sortable: false },
  { id: "name",  title: "Name",     flex: true,    align: "left",   sortable: true  },
  { id: "size",  title: "Size",     fixed: "8ch",  align: "right",  sortable: true  },
  { id: "mtime", title: "Modified", fixed: "16ch", align: "right",  sortable: true  },
];
function currentSort(paneId) {
  const t = activeTab(paneId);
  const col = (t && t.sortColumn) || "name";
  const dir = (t && t.sortDirection) || "asc";
  return { col, dir };
}

function sortIndicator(paneId, colId) {
  const { col, dir } = currentSort(paneId);
  if (col !== colId) return "";
  return dir === "asc" ? " ▲" : " ▼";
}

async function cycleSort(paneId, colId) {
  const t = activeTab(paneId);
  if (!t) return;
  const { col, dir } = currentSort(paneId);
  const nextDir = (col === colId && dir === "asc") ? "desc" : "asc";
  try {
    await callUnary("SetTabSort", {
      paneId, tabId: t.tabId, sortColumn: colId, sortDirection: nextDir,
    });
  } catch (err) { console.debug("SetTabSort:", err.message); }
}

function entrySortKey(e, colId) {
  switch (colId) {
    case "name":  return (e.name || "").toLocaleLowerCase();
    case "size":
      // Folders: prefer the computed total bytes if we have one
      // (Space / Alt+Shift+Enter). Otherwise fall back to the
      // entry's reported size, which for directories is usually 0
      // (so they tie and the localeCompare tiebreak orders by name).
      if (e.isDir) {
        const b = computedDirBytes.get(computedKey(e.path));
        return (b != null) ? b : parseInt(e.size || "0", 10);
      }
      return parseInt(e.size || "0", 10);
    case "mtime": return e.modTime || "";
    default:      return "";
  }
}

function sortEntries(paneId) {
  const { col, dir } = currentSort(paneId);
  const mult = dir === "asc" ? 1 : -1;
  // Preserve ".." at index 0 if present.
  const list = entries[paneId];
  if (!list) return;
  const first = list[0];
  const rest = first && first.__parent ? list.slice(1) : list.slice();
  rest.sort((a, b) => {
    // Directories always group above files regardless of which column
    // is selected or which direction. Within each group, entries
    // sort by the selected column — so clicking Modified re-orders
    // folders by their mtime, and clicking Size re-orders folders
    // by their computed totals (when available).
    if (!!a.isDir !== !!b.isDir) return a.isDir ? -1 : 1;
    const ka = entrySortKey(a, col), kb = entrySortKey(b, col);
    if (ka < kb) return -1 * mult;
    if (ka > kb) return  1 * mult;
    // Tiebreak by name so ordering is stable across renders.
    return (a.name || "").localeCompare(b.name || "");
  });
  entries[paneId] = first && first.__parent ? [first, ...rest] : rest;
}
async function loadColumns() {
  try {
    const res = await fetch("/columns.json");
    if (res.ok) {
      const fromServer = await res.json();
      // The shared Go model uses Weight for flexing (Fyne's layout
      // primitive). The web renderer treats any column with weight > 0
      // as a flex column (1fr). SIZE/MODIFIED carry Fixed: "Nch" which
      // overrides Weight in gridTemplate.
      if (Array.isArray(fromServer)) {
        for (const c of fromServer) {
          if (!c.fixed && c.weight > 0) c.flex = true;
        }
        COLUMNS = fromServer;
      }
    }
  } catch (e) { /* keep defaults */ }
}

// loadIconSprite pulls the SVG sprite built from the shared Go icons package
// and injects it into the DOM so `<use href="#icon-...">` resolves. Fyne uses
// the same icons.<Name> values directly, giving both renderers identical glyphs.
async function loadIconSprite() {
  try {
    const res = await fetch("/icons.sprite.svg");
    if (!res.ok) return;
    const holder = document.getElementById("icon-sprite");
    if (holder) holder.innerHTML = await res.text();
  } catch (e) { console.debug("loadIconSprite:", e.message); }
}

// measuredCharWidth caches the actual rendered pixel-advance of a
// Mononoki character at the row's font-size (13 px). Computed once
// against the live DOM so it tracks whatever font ended up loading
// (Mononoki, fallback ui-monospace, system Menlo, …). Used to size
// fixed-character columns precisely — `ch` resolves against the
// container's own font-size and varies per font's glyph metrics, so
// "8ch" alone could leave noticeable empty space in the column. A
// measured pixel value snaps to exactly N character widths.
let measuredCharWidth = 0;
function charWidthPx() {
  if (measuredCharWidth > 0) return measuredCharWidth;
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;font-family:'Mononoki',ui-monospace,'SF Mono',Menlo,monospace;font-size:13px;white-space:pre";
  probe.textContent = "0".repeat(20);
  document.body.appendChild(probe);
  const w = probe.getBoundingClientRect().width / 20;
  probe.remove();
  measuredCharWidth = w > 0 ? w : 7.5;
  return measuredCharWidth;
}

// recomputeFixedCols is intentionally a no-op now: SIZE / MODIFIED
// widths come from the COLUMNS spec's literal `Nch` value resolved
// against the measured monospace char width, which is identical for
// every listing. Keeping the symbol so existing call sites still link.
function recomputeFixedCols(_paneId) { /* no-op */ }

function gridTemplate(_paneId) {
  return COLUMNS.map(c => {
    // SIZE / MODIFIED: fixed pixel width, measured from the row's
    // actual monospace glyph advance so 8ch / 16ch land tight.
    if (c.fixed) {
      const m = String(c.fixed).match(/^(\d+(?:\.\d+)?)ch$/);
      if (m) return Math.ceil(parseFloat(m[1]) * charWidthPx()) + "px";
      return c.fixed;
    }
    // NAME: take all remaining row width, shrinkable to 0 so a narrow
    // pane truncates the filename (with ellipsis) instead of pushing
    // SIZE / MODIFIED off the right edge.
    if (c.flex) return "minmax(0, 1fr)";
    // ICON: fixed minWidth px.
    return (c.minWidth || 24) + "px";
  }).join(" ");
}

function renderColumnHeader(paneId) {
  const hdr = document.getElementById(`cols-${paneId}`);
  hdr.style.gridTemplateColumns = gridTemplate(paneId);
  hdr.replaceChildren(...COLUMNS.map(c => {
    const d = document.createElement("div");
    d.className = "cell align-" + c.align + (c.sortable ? " sortable" : "");
    d.textContent = c.title + sortIndicator(paneId, c.id);
    if (c.sortable) {
      d.title = `Sort by ${c.title}`;
      d.onclick = () => cycleSort(paneId, c.id);
    }
    return d;
  }));
}

// computedDirSizes caches human-readable folder sizes the user has requested
// via the Space key. Keyed by VPath string ("scheme:path").
const computedDirSizes = new Map();
// Parallel cache holding the raw byte count for computed folders.
// entrySortKey reads this so the Size column sorts folders by their
// real total bytes (after Space / Alt+Shift+Enter has populated it),
// instead of every folder tying at the inode's 0-byte size.
const computedDirBytes = new Map();

function computedKey(vp) {
  return (vp && vp.scheme || "") + ":" + (vp && vp.path || "");
}

function formatSize(entry) {
  if (entry.isDir) {
    // The ".." parent row is structural — showing "<DIR>" for it is
    // noise since the user already knows it's a folder.
    if (entry.__parent) return "";
    const cached = computedDirSizes.get(computedKey(entry.path));
    return cached || "<DIR>";
  }
  const n = parseInt(entry.size || "0", 10);
  return humanSize(n);
}

async function computeDirSize(entry) {
  if (!entry || !entry.isDir || entry.__parent) return;
  const key = computedKey(entry.path);
  computedDirSizes.set(key, "computing…");
  render();
  try {
    const res = await callUnary("ComputeSize", { path: entry.path });
    const b = parseInt(res.bytes || "0", 10);
    computedDirSizes.set(key, humanSize(b));
    computedDirBytes.set(key, b);
  } catch (err) {
    computedDirSizes.delete(key);
    computedDirBytes.delete(key);
    console.debug("ComputeSize:", err.message);
  }
  render();
}

// computeAllDirSizes walks the active pane's listing sequentially and
// calls ComputeSize for every sub-folder, populating computedDirSizes
// so the SIZE column lights up across the whole pane. Mirrors Total
// Commander's Alt+Shift+Enter. Sequential (one RPC at a time) to keep
// remote backends like sftp/gdrive happy; cancellable via the pane
// overlay's Cancel button.
async function computeAllDirSizes(paneId) {
  const list = (entries[paneId] || []).filter(e => e.isDir && !e.__parent);
  if (list.length === 0) return;
  const ctrl = showPaneOverlay(paneId, `Computing 0 / ${list.length}…`);
  // Pre-mark every target row so the SIZE column shows the
  // work-in-progress state for the whole listing up front, not just
  // the active row. formatSize already reads computedDirSizes via
  // computedKey() so this lights up immediately on the next render().
  for (const e of list) computedDirSizes.set(computedKey(e.path), "computing…");
  render();
  let done = 0;
  try {
    for (const e of list) {
      if (ctrl.signal.aborted) break;
      const key = computedKey(e.path);
      try {
        // Pass the abort signal into the RPC so Cancel / Esc aborts
        // the IN-FLIGHT compute on the daemon side (its ComputeSize
        // walk honors ctx.Err()) instead of just skipping to the
        // next folder. Without this, a single 200 GB folder would
        // make Cancel feel unresponsive until that walk finished.
        const res = await callUnary("ComputeSize", { path: e.path }, { signal: ctrl.signal });
        const b = parseInt(res.bytes || "0", 10);
        computedDirSizes.set(key, humanSize(b));
        computedDirBytes.set(key, b);
      } catch (err) {
        computedDirSizes.delete(key);
        computedDirBytes.delete(key);
        // Don't spam the console for the expected abort path.
        if (!ctrl.signal.aborted) console.debug("ComputeSize:", err.message);
      }
      done++;
      const txt = document.getElementById(`overlay-text-${paneId}`);
      if (txt && overlayCtrl[paneId] === ctrl) {
        txt.textContent = `Computing ${done} / ${list.length}…`;
      }
      render();
    }
  } finally {
    // On abort, any folders we never got to are still showing
    // "computing…" — drop those placeholders so they revert to <DIR>
    // instead of looking permanently stuck.
    if (ctrl.signal.aborted) {
      for (const e of list.slice(done)) {
        const key = computedKey(e.path);
        if (computedDirSizes.get(key) === "computing…") {
          computedDirSizes.delete(key);
        }
      }
      render();
    }
    hidePaneOverlay(paneId, ctrl);
  }
}

function formatMtime(entry) {
  // entry.modTime arrives as an ISO-8601 string in UTC (e.g. "2026-04-19T21:28:00Z").
  // `new Date(iso)` parses it as an absolute instant; the getFullYear/Month/…
  // accessors then project it into the browser's local timezone for display.
  return formatIsoTime(entry && entry.modTime);
}

function formatCtime(entry) {
  return formatIsoTime(entry && entry.createTime);
}

function formatIsoTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// --- state mirror ---------------------------------------------------------
const state = {
  panes: { left: { tabs: [], activeTabId: "" }, right: { tabs: [], activeTabId: "" } },
  ops: {},
  bookmarks: [],
  syncPairings: [],
  notes: "",
};

function isBookmarked(cwd) {
  if (!cwd) return false;
  return (state.bookmarks || []).some(b =>
    b.path && b.path.scheme === cwd.scheme && b.path.path === cwd.path);
}

// --- context menu ---------------------------------------------------------
const ctxMenu    = document.getElementById("ctx-menu");
const ctxSubmenu = document.getElementById("ctx-submenu");
function hideCtxMenu() {
  ctxMenu.style.display    = "none";
  ctxSubmenu.style.display = "none";
}
function hideCtxSubmenu() { ctxSubmenu.style.display = "none"; }
document.addEventListener("click", hideCtxMenu);
document.addEventListener("contextmenu", (ev) => {
  // Text inputs keep the native menu (for copy/paste/spellcheck);
  // everywhere else commander owns right-click, so suppress the
  // browser default and close any open commander menu.
  const ed = ev.target.closest("input, textarea");
  if (!ed) ev.preventDefault();
  if (!ev.target.closest(".tab") && !ev.target.closest(".row") && !ev.target.closest(".pane-header") && !ev.target.closest(".term-wrap") && !ev.target.closest(".nav") && !ev.target.closest(".new-tab-btn") && !ev.target.closest(".list")) hideCtxMenu();
});
window.addEventListener("blur", hideCtxMenu);

function buildCtxItem(it, anyIcon) {
  if (it.separator) {
    const s = document.createElement("div");
    s.className = "ctx-sep";
    return s;
  }
  const d = document.createElement("div");
  const hasChildren = Array.isArray(it.children) && it.children.length > 0;
  // Normalize single rightAction into the rightActions array so the
  // render loop handles one or many the same way.
  const rightActions = Array.isArray(it.rightActions)
    ? it.rightActions
    : (it.rightAction ? [it.rightAction] : []);
  const hasRightAction = rightActions.length > 0;
  d.className = "item" + (it.disabled ? " disabled" : "") + (hasChildren ? " has-children" : "") + (hasRightAction ? " has-right-action" : "") + (it.inert ? " inert" : "") + (it.header ? " header" : "");
  if (it.iconId) {
    d.innerHTML = `<svg class="glyph"><use href="#${it.iconId}"/></svg>`;
  } else if (it.iconSvg) {
    // Plugin-supplied glyph: raw SVG markup the plugin shipped via Init.
    // Daemon is trusted; the SVG renders inline and we tag it with the
    // shared `glyph` class so the existing sizing/color CSS applies.
    const slot = document.createElement("span");
    slot.innerHTML = it.iconSvg;
    const svg = slot.querySelector("svg");
    if (svg) {
      svg.classList.add("glyph");
      d.appendChild(svg);
    }
  } else if (it.emoji) {
    // Emoji slot occupies the same width as the sprite icon so rows
    // with mixed icon styles still line up vertically.
    const e = document.createElement("span");
    e.className = "glyph-emoji";
    e.textContent = it.emoji;
    d.appendChild(e);
  } else if (anyIcon) {
    d.innerHTML = `<span class="glyph-placeholder"></span>`;
  }
  const lbl = document.createElement("span");
  lbl.textContent = it.label;
  d.appendChild(lbl);
  // Optional right-aligned subtitle. Use a separate span pushed via
  // margin-left:auto so the parenthetical text stacks to the right
  // edge of the row instead of being concatenated into the label.
  if (it.subtitle) {
    const sub = document.createElement("span");
    sub.className = "ctx-subtitle";
    sub.textContent = it.subtitle;
    d.appendChild(sub);
  }
  if (!it.disabled && !it.inert && !hasChildren) {
    d.onclick = (ev) => {
      ev.stopPropagation();
      hideCtxMenu();
      it.onClick();
    };
  }
  if (hasChildren) {
    const caret = document.createElement("span");
    caret.className = "submenu-caret";
    caret.innerHTML = `<svg><use href="#icon-arrow-right"/></svg>`;
    d.appendChild(caret);
    if (!it.disabled) {
      d.addEventListener("mouseenter", () => openSubmenu(d, it.children));
    }
  }
  // rightActions: one or more secondary buttons flush-right on the row.
  // Each can carry an optional text label and an optional color token
  // (currently "green"). Only the first gets the margin-left:auto
  // treatment; subsequent buttons pack to the right of it.
  rightActions.forEach((ra, idx) => {
    const el = document.createElement("span");
    el.className = "ctx-right-action" + (ra.color ? " ctx-right-action-" + ra.color : "") + (idx > 0 ? " ctx-right-action-extra" : "");
    el.title = ra.title || "";
    let inner = "";
    if (ra.iconId) inner += `<svg class="glyph"><use href="#${ra.iconId}"/></svg>`;
    if (ra.label)  inner += `<span class="ctx-ra-label">${ra.label}</span>`;
    el.innerHTML = inner;
    el.onclick = (ev) => {
      ev.stopPropagation();
      hideCtxMenu();
      ra.onClick();
    };
    d.appendChild(el);
  });
  return d;
}

// clampToViewport nudges the (x, y) top-left of a menu element so it stays
// on-screen — needed for menus anchored near the right edge (e.g. the right
// pane's bookmarks button).
function clampToViewport(el, x, y) {
  el.style.left = x + "px";
  el.style.top  = y + "px";
  el.style.display = "block";
  const r = el.getBoundingClientRect();
  const pad = 4;
  let nx = x, ny = y;
  if (r.right > window.innerWidth)   nx = Math.max(pad, window.innerWidth  - r.width  - pad);
  if (r.bottom > window.innerHeight) ny = Math.max(pad, window.innerHeight - r.height - pad);
  if (nx !== x) el.style.left = nx + "px";
  if (ny !== y) el.style.top  = ny + "px";
}

function openSubmenu(anchor, children) {
  const rect = anchor.getBoundingClientRect();
  const anyIcon = children.some(c => c.iconId || c.iconSvg || c.emoji);
  ctxSubmenu.replaceChildren(...children.map(c => {
    const d = buildCtxItem(c, anyIcon);
    // Submenu clicks must also dismiss the parent.
    if (d.onclick) {
      const orig = d.onclick;
      d.onclick = (ev) => { hideCtxSubmenu(); orig(ev); };
    }
    return d;
  }));
  // Measure the submenu off-screen first so we can decide whether to
  // open it to the right of the parent item or flip it to the left of
  // the parent menu (when right-of-anchor would overflow the
  // viewport). Sliding it leftward "into" the viewport — the previous
  // clampToViewport behaviour — overlapped the parent menu and made
  // the other top-level items unhoverable.
  ctxSubmenu.style.display = "block";
  ctxSubmenu.style.left    = "-9999px";
  ctxSubmenu.style.top     = "-9999px";
  const sub    = ctxSubmenu.getBoundingClientRect();
  const parent = ctxMenu.getBoundingClientRect();
  const pad    = 4;
  let x = rect.right;
  if (x + sub.width > window.innerWidth - pad) {
    x = parent.left - sub.width;          // flip to the left of the parent menu
    if (x < pad) x = pad;
  }
  let y = rect.top;
  if (y + sub.height > window.innerHeight - pad) {
    y = Math.max(pad, window.innerHeight - sub.height - pad);
  }
  ctxSubmenu.style.left = x + "px";
  ctxSubmenu.style.top  = y + "px";
}

function showCtxMenu(x, y, items) {
  hideCtxSubmenu();
  const anyIcon = items.some(it => it.iconId || it.iconSvg || it.emoji);
  ctxMenu.replaceChildren(...items.map(it => buildCtxItem(it, anyIcon)));
  // Hide the submenu when hovering a leaf item — stops stale submenus from
  // lingering after the cursor leaves a "has-children" row.
  for (const child of ctxMenu.children) {
    if (!child.classList.contains("has-children")) {
      child.addEventListener("mouseenter", hideCtxSubmenu);
    }
  }
  clampToViewport(ctxMenu, x, y);
}

// archiveFormat infers the container kind from an entry's filename and
// returns one of the ArchiveFormat proto enum strings, or "" when the
// entry isn't a recognized archive. Keep in sync with detectArchiveFormat
// in internal/daemon/server/launch.go.
function archiveFormat(entry) {
  if (!entry || entry.isDir || !entry.name) return "";
  const n = entry.name.toLowerCase();
  if (n.endsWith(".zip"))                          return "ARCHIVE_FORMAT_ZIP";
  if (n.endsWith(".tar.gz") || n.endsWith(".tgz")) return "ARCHIVE_FORMAT_TAR_GZ";
  if (n.endsWith(".tar.xz") || n.endsWith(".txz")) return "ARCHIVE_FORMAT_TAR_XZ";
  return "";
}

function showRowMenu(paneId, entry, x, y) {
  const detected = archiveFormat(entry);
  const packFormat = (label, fmt) => ({
    label,
    // Packing is not useful against archives; disable when we'd be
    // wrapping a zip inside another zip etc.
    disabled: !!detected,
    onClick: async () => {
      try { await callUnary("PackArchive", { source: entry.path, format: fmt }); reloadPane(paneId); }
      catch (e) { showInfo(e.message); }
    },
  });
  const unpackFormat = (label, fmt) => ({
    label,
    // Each unpack sub-item is only enabled for a matching filename; the
    // daemon also infers from extension, but surfacing disabled/enabled
    // state up-front keeps the menu self-documenting.
    disabled: detected !== fmt,
    onClick: async () => {
      try { await callUnary("UnpackArchive", { archive: entry.path, format: fmt }); reloadPane(paneId); }
      catch (e) { showInfo(e.message); }
    },
  });
  const otherPaneIdForOpen = paneId === "left" ? "right" : "left";
  const items = [
    {
      label: "in new tab here",
      iconId: "icon-tab-new",
      // Only directories make sense as a tab cwd; files can't be tabs.
      disabled: !entry.isDir,
      onClick: async () => {
        try { await callUnary("OpenTab", { paneId, cwd: entry.path }); }
        catch (e) { showInfo(e.message); }
      },
    },
    {
      label: "in new tab there",
      iconId: "icon-tab-new",
      disabled: !entry.isDir,
      onClick: async () => {
        try { await callUnary("OpenTab", { paneId: otherPaneIdForOpen, cwd: entry.path }); }
        catch (e) { showInfo(e.message); }
      },
    },
    {
      label: "open with",
      iconId: "icon-gear",
      disabled: !!entry.isDir,
      children: [
        {
          label: "vscode",
          onClick: async () => {
            try { await callUnary("LaunchEditor", { path: entry.path, editor: "vscode" }); }
            catch (e) { showInfo(e.message); }
          },
        },
        {
          label: "vim",
          onClick: async () => {
            try { await callUnary("LaunchEditor", { path: entry.path, editor: "vim" }); }
            catch (e) { showInfo(e.message); }
          },
        },
      ],
    },
    {
      label: "pack",
      iconId: "icon-pack",
      children: [
        packFormat("zip",    "ARCHIVE_FORMAT_ZIP"),
        packFormat("tar.gz", "ARCHIVE_FORMAT_TAR_GZ"),
        packFormat("tar.xz", "ARCHIVE_FORMAT_TAR_XZ"),
      ],
    },
    {
      label: "unpack",
      iconId: "icon-pack",
      disabled: !detected,
      children: [
        unpackFormat("zip",    "ARCHIVE_FORMAT_ZIP"),
        unpackFormat("tar.gz", "ARCHIVE_FORMAT_TAR_GZ"),
        unpackFormat("tar.xz", "ARCHIVE_FORMAT_TAR_XZ"),
      ],
    },
    { separator: true },
    {
      label: "copy path",
      iconId: "icon-copy",
      // Browser clipboard write — copies the formatted path so users can
      // paste it into a terminal / editor / chat. navigator.clipboard
      // requires a secure context (localhost qualifies); we surface the
      // failure mode if it ever rejects (e.g. iframe without permission).
      onClick: async () => {
        const line = formatCwdPath(entry.path);
        if (!line) return;
        try { await navigator.clipboard.writeText(line); }
        catch (e) { showInfo("copy failed: " + e.message); }
      },
    },
    // For symlinks: a second clipboard entry that writes the link's
    // target string. The target may be relative ("../sbin") or absolute
    // ("/usr/sbin") — we copy verbatim what readlink() returned, since
    // resolution semantics depend on the caller's CWD. Only injected
    // when the row is actually a symlink so the menu stays uncluttered
    // for plain files / dirs.
    ...(entry.isSymlink ? [{
      label: "copy target path",
      iconId: "icon-target",
      onClick: async () => {
        const raw = entry.symlinkTarget || "";
        if (!raw) { showInfo("symlink target not resolved"); return; }
        // Resolve relative targets against the symlink's parent
        // directory so the clipboard always gets an absolute path
        // that's usable from anywhere (terminal, editor, etc.).
        // Absolute targets pass through `normalizePosixPath` to
        // collapse "//", "." and ".." segments — the same
        // canonicalization the daemon's local provider applies.
        const resolved = resolveSymlinkAbsolute(entry.path && entry.path.path || "", raw);
        const line = formatCwdPath({ scheme: (entry.path && entry.path.scheme) || "file", path: resolved });
        try { await navigator.clipboard.writeText(line); }
        catch (e) { showInfo("copy failed: " + e.message); }
      },
    }] : []),
    {
      label: "bookmark",
      iconId: "icon-bookmarks",
      // Bookmarks are folder-only — you navigate into them, not at files.
      disabled: !entry.isDir,
      onClick: async () => {
        try { await callUnary("AddBookmark", { name: entry.name || "", path: entry.path }); }
        catch (e) { showInfo(e.message); }
      },
    },
    {
      label: "stash",
      iconId: "icon-stash",
      onClick: async () => {
        try { await callUnary("AddToStash", { paths: [entry.path] }); }
        catch (e) { showInfo(e.message); }
      },
    },
    {
      label: "note",
      iconId: "icon-form-edit",
      // Append the formatted path on its own line to the workspace notes
      // and persist via SetNotes. formatCwdPath gives the same string
      // the header / tab title uses, so what the user sees is what they
      // save (sftp:// URLs for SFTP, raw paths for local, etc.).
      onClick: async () => {
        const line = formatCwdPath(entry.path);
        if (!line) return;
        const cur = state.notes || "";
        const next = cur ? (cur.endsWith("\n") ? cur + line : cur + "\n" + line) : line;
        try { await callUnary("SetNotes", { notes: next }); }
        catch (e) { showInfo(e.message); }
      },
    },
    {
      // Folder-sync pairing. Partner side is the OTHER pane's cwd;
      // direction is implicit (clicked folder is source, partner is
      // destination container). Dialog asks for the interval and saves
      // via AddSyncPairing.
      label: "sync",
      iconId: "icon-sync",
      disabled: !entry.isDir,
      onClick: () => openSyncPairingDialog(paneId, entry),
    },
    { separator: true },
    {
      label: "delete",
      iconId: "icon-trash",
      onClick: async () => {
        if (!(await showConfirm(`delete "${entry.name}"?`))) return;
        try { await callUnary("StartDelete", { targets: [entry.path] }); }
        catch (e) { showInfo(e.message); }
      },
    },
    {
      label: "clone",
      iconId: "icon-clone",
      onClick: async () => {
        try { await callUnary("DuplicateEntry", { path: entry.path }); reloadPane(paneId); }
        catch (e) { showInfo(e.message); }
      },
    },
    {
      label: "sym-link",
      iconId: "icon-link",
      onClick: async () => {
        try { await callUnary("CreateSymlink", { target: entry.path }); reloadPane(paneId); }
        catch (e) { showInfo(e.message); }
      },
    },
    { separator: true },
    {
      label: "cut",
      iconId: "icon-cut",
      onClick: async () => {
        try { await callUnary("SetClipboard", { clipboard: { mode: "MODE_CUT", paths: [entry.path] } }); }
        catch (e) { showInfo(e.message); }
      },
    },
    {
      label: "copy",
      iconId: "icon-copy",
      onClick: async () => {
        try { await callUnary("SetClipboard", { clipboard: { mode: "MODE_COPY", paths: [entry.path] } }); }
        catch (e) { showInfo(e.message); }
      },
    },
    {
      label: "paste",
      iconId: "icon-paste",
      disabled: !(state.clipboard && state.clipboard.paths && state.clipboard.paths.length),
      // Route through doPaste so the foreground progress modal pops
      // (current file + Cancel/Background). Same as the toolbar /
      // Ctrl+V flow — paste is always an immediate op, never queued.
      onClick: () => doPaste(paneId),
    },
    { separator: true },
    {
      label: "properties",
      iconId: "icon-info",
      onClick: () => {
        // Select the row first so showProperties picks up just this
        // entry rather than whatever selection existed before.
        setSelection(paneId, []);
        setCursor(paneId, entry.name);
        showProperties(paneId);
      },
    },
  ];
  showCtxMenu(x, y, items);
}

function showTabMenu(paneId, tab, x, y) {
  const isTerm = tab.kind === "TAB_KIND_TERMINAL";
  const bookmarked = !isTerm && isBookmarked(tab.cwd);
  const items = [
    {
      label: "close",
      iconId: "icon-close",
      // Pinned tabs ignore close (matching the close-button behavior on
      // the tab silhouette) — the menu shows it disabled so the user
      // can see why nothing's happening.
      disabled: !!tab.pinned,
      onClick: () => closeTabById(paneId, tab.tabId),
    },
    { separator: true },
    { label: tab.pinned ? "unpin" : "pin", emoji: "📌", onClick: () => togglePin(paneId, tab) },
  ];
  // File tabs (including sftp:// ones rooted at a mounted SSH alias):
  // clone via a submenu so the user picks the destination pane explicitly.
  if (!isTerm) {
    const otherPane = paneId === "left" ? "right" : "left";
    items.push({
      label: "clone",
      iconId: "icon-clone",
      children: [
        { label: "tab here",  iconId: "icon-tab-new", onClick: () => duplicateTab(paneId,    tab) },
        { label: "tab there", iconId: "icon-tab-new", onClick: () => duplicateTab(otherPane, tab) },
      ],
    });
    if (!bookmarked) {
      items.push({ label: "bookmark", iconId: "icon-bookmarks", onClick: () => addBookmark(tab) });
    }
  }
  // SSH terminal tabs: "see files" mounts the same host over SFTP and
  // opens a file tab on the OTHER pane at the remote home — lets the
  // user browse remote files without losing their shell.
  if (isTerm && tab.sshAlias) {
    items.push({
      label: "browse files",
      iconId: "icon-sftp",
      onClick: () => seeFilesForSshTab(paneId, tab),
    });
  }
  showCtxMenu(x, y, items);
}

async function seeFilesForSshTab(paneId, tab) {
  const alias = tab.sshAlias;
  if (!alias) return;
  const otherPane = paneId === "left" ? "right" : "left";
  try {
    const res = await callUnary("MountSshHost", { alias });
    const cwd = res && (res.cwd || res.mountRoot);
    if (!cwd || !cwd.scheme) { showInfo("mount failed: empty path"); return; }
    await callUnary("OpenTab", { paneId: otherPane, cwd });
  } catch (err) { showInfo(err.message); }
}

async function duplicateTab(paneId, tab) {
  try { await callUnary("OpenTab", { paneId, cwd: tab.cwd }); }
  catch (err) { showInfo(err.message); }
}
async function togglePin(paneId, tab) {
  try { await callUnary("SetTabPinned", { paneId, tabId: tab.tabId, pinned: !tab.pinned }); }
  catch (err) { showInfo(err.message); }
}
async function addBookmark(tab) {
  try { await callUnary("AddBookmark", { name: tab.title || "", path: tab.cwd }); }
  catch (err) { showInfo(err.message); }
}
async function removeBookmark(tab) {
  try { await callUnary("RemoveBookmark", { path: tab.cwd }); }
  catch (err) { showInfo(err.message); }
}

function applyEvent(ev) {
  if (ev.delta) {
    for (const m of ev.delta.mutations || []) {
      if (m.replaceAll) {
        state.panes = m.replaceAll.snapshot.panes || { left: {}, right: {} };
        for (const p of Object.keys(state.panes)) {
          state.panes[p].tabs = state.panes[p].tabs || [];
        }
        state.bookmarks = m.replaceAll.snapshot.bookmarks || [];
        state.syncPairings = m.replaceAll.snapshot.syncPairings || [];
        state.activePane = m.replaceAll.snapshot.activePane || "left";
        state.clipboard = m.replaceAll.snapshot.clipboard || null;
        state.theme = m.replaceAll.snapshot.theme || "dark";
        state.stash = (m.replaceAll.snapshot.stash || []).slice();
        state.settings = (m.replaceAll.snapshot.settings && m.replaceAll.snapshot.settings.kv) || {};
        state.notes = m.replaceAll.snapshot.notes || "";
      } else if (m.paneTabAdded) {
        const p = state.panes[m.paneTabAdded.paneId] ||= { tabs: [], activeTabId: "" };
        p.tabs.push(m.paneTabAdded.tab);
      } else if (m.paneTabRemoved) {
        const p = state.panes[m.paneTabRemoved.paneId];
        // Pick off the departing tab BEFORE splicing so we know its
        // terminal session id (if any) and can tear down the matching
        // xterm instance — the daemon-side PTY is already gone.
        const leaving = p && p.tabs.find(t => t.tabId === m.paneTabRemoved.tabId);
        if (leaving && leaving.kind === "TAB_KIND_TERMINAL" && leaving.terminalSessionId) {
          disposeTerminalBySession(leaving.terminalSessionId);
        }
        if (p) p.tabs = p.tabs.filter(t => t.tabId !== m.paneTabRemoved.tabId);
        delete entriesByTab[m.paneTabRemoved.paneId][m.paneTabRemoved.tabId];
      } else if (m.paneActiveTabChanged) {
        const p = state.panes[m.paneActiveTabChanged.paneId];
        if (p) p.activeTabId = m.paneActiveTabChanged.activeTabId;
      } else if (m.paneTabCwdChanged) {
        const p = state.panes[m.paneTabCwdChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabCwdChanged.tabId);
          if (tab) {
            tab.cwd = m.paneTabCwdChanged.cwd;
            tab.cwdDisplay = m.paneTabCwdChanged.cwdDisplay || "";
            tab.title = cwdTitle(tab.cwd);
          }
        }
      } else if (m.paneTabSortChanged) {
        const p = state.panes[m.paneTabSortChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabSortChanged.tabId);
          if (tab) {
            tab.sortColumn = m.paneTabSortChanged.sortColumn;
            tab.sortDirection = m.paneTabSortChanged.sortDirection;
          }
        }
      } else if (m.paneTabCursorChanged) {
        const p = state.panes[m.paneTabCursorChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabCursorChanged.tabId);
          if (tab) tab.cursorName = m.paneTabCursorChanged.cursorName || "";
        }
      } else if (m.paneTabSelectionChanged) {
        const p = state.panes[m.paneTabSelectionChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabSelectionChanged.tabId);
          if (tab) tab.selectedNames = (m.paneTabSelectionChanged.selectedNames || []).slice();
        }
      } else if (m.paneTabPinnedChanged) {
        const p = state.panes[m.paneTabPinnedChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabPinnedChanged.tabId);
          if (tab) tab.pinned = !!m.paneTabPinnedChanged.pinned;
        }
      } else if (m.activePaneChanged) {
        state.activePane = m.activePaneChanged.activePane || "left";
      } else if (m.paneTabShowHiddenFilesChanged) {
        const p = state.panes[m.paneTabShowHiddenFilesChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabShowHiddenFilesChanged.tabId);
          if (tab) tab.showHiddenFiles = !!m.paneTabShowHiddenFilesChanged.value;
        }
      } else if (m.paneTabShowFilterBarChanged) {
        const p = state.panes[m.paneTabShowFilterBarChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabShowFilterBarChanged.tabId);
          if (tab) tab.showFilterBar = !!m.paneTabShowFilterBarChanged.value;
        }
      } else if (m.paneTabShowSearchBarChanged) {
        const p = state.panes[m.paneTabShowSearchBarChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabShowSearchBarChanged.tabId);
          if (tab) tab.showSearchBar = !!m.paneTabShowSearchBarChanged.value;
        }
      } else if (m.paneTabSearchChanged) {
        const p = state.panes[m.paneTabSearchChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabSearchChanged.tabId);
          if (tab) tab.searchQuery = m.paneTabSearchChanged.searchQuery || "";
        }
      } else if (m.paneTabSearchCaseSensitiveChanged) {
        const p = state.panes[m.paneTabSearchCaseSensitiveChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabSearchCaseSensitiveChanged.tabId);
          if (tab) tab.searchCaseSensitive = !!m.paneTabSearchCaseSensitiveChanged.caseSensitive;
        }
      } else if (m.paneTabTitleChanged) {
        const p = state.panes[m.paneTabTitleChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabTitleChanged.tabId);
          if (tab) tab.title = m.paneTabTitleChanged.title || "";
        }
      } else if (m.clipboardChanged) {
        state.clipboard = m.clipboardChanged.clipboard || null;
      } else if (m.themeChanged) {
        state.theme = m.themeChanged.theme || "dark";
      } else if (m.notesChanged) {
        state.notes = m.notesChanged.notes || "";
      } else if (m.settingsChanged) {
        state.settings = (m.settingsChanged.kv) || {};
        if (typeof applySettingsToDialog === "function") applySettingsToDialog();
      } else if (m.stashChanged) {
        state.stash = (m.stashChanged.items || []).slice();
      } else if (m.paneTabHistoryChanged) {
        const p = state.panes[m.paneTabHistoryChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabHistoryChanged.tabId);
          if (tab) {
            tab.history = m.paneTabHistoryChanged.history || [];
            tab.historyIndex = m.paneTabHistoryChanged.historyIndex || 0;
          }
        }
      } else if (m.paneTabFilterChanged) {
        const p = state.panes[m.paneTabFilterChanged.paneId];
        if (p) {
          const tab = p.tabs.find(t => t.tabId === m.paneTabFilterChanged.tabId);
          if (tab) tab.filterText = m.paneTabFilterChanged.filterText || "";
        }
      } else if (m.paneTabsReordered) {
        const p = state.panes[m.paneTabsReordered.paneId];
        if (p) {
          const byID = new Map((p.tabs || []).map(t => [t.tabId, t]));
          const order = m.paneTabsReordered.tabOrder || [];
          const ordered = [];
          for (const id of order) {
            const t = byID.get(id);
            if (t) { ordered.push(t); byID.delete(id); }
          }
          for (const t of (p.tabs || [])) if (byID.has(t.tabId)) ordered.push(t);
          p.tabs = ordered;
        }
      } else if (m.bookmarkAdded) {
        state.bookmarks = state.bookmarks || [];
        state.bookmarks.push(m.bookmarkAdded.bookmark);
      } else if (m.bookmarkRemoved) {
        const p = m.bookmarkRemoved.path;
        state.bookmarks = (state.bookmarks || []).filter(b =>
          !(b.path && b.path.scheme === p.scheme && b.path.path === p.path));
      } else if (m.syncPairingUpsert) {
        const p = m.syncPairingUpsert.pairing;
        if (p && p.id) {
          state.syncPairings = state.syncPairings || [];
          const i = state.syncPairings.findIndex(x => x.id === p.id);
          if (i >= 0) state.syncPairings[i] = p;
          else state.syncPairings.push(p);
          if (typeof renderSyncPairingsManager === "function" && syncPairingsDialogOpen())
            renderSyncPairingsManager();
          refreshFooterActivityDots();
        }
      } else if (m.syncPairingRemoved) {
        const id = m.syncPairingRemoved.id;
        state.syncPairings = (state.syncPairings || []).filter(p => p.id !== id);
        if (typeof renderSyncPairingsManager === "function" && syncPairingsDialogOpen())
          renderSyncPairingsManager();
        refreshFooterActivityDots();
      } else if (m.opUpsert) {
        const next = m.opUpsert.op;
        const prev = state.ops[next.opId];
        state.ops[next.opId] = next;
        // When an op reaches a terminal phase (DONE/FAILED/CANCELLED) after
        // having been RUNNING, refresh both panes so the file list reflects
        // any copies/moves/deletes that just completed.
        const prevPhase = prev && prev.phase;
        const terminal = next.phase === "OP_PHASE_DONE" ||
                         next.phase === "OP_PHASE_FAILED" ||
                         next.phase === "OP_PHASE_CANCELLED";
        if (terminal && prevPhase !== next.phase) {
          reloadPane("left");
          reloadPane("right");
        }
        if (opsQueueDialog.open) renderOpsQueueBody();
        refreshOpsQButton();
        refreshFooterActivityDots();
        // Sync-spawned ops drive the Run/Pause/Resume icon in the
        // pairings manager — re-render when their phase flips so the
        // button reflects the live state without an extra round-trip.
        if (next.syncPairingId &&
            typeof renderSyncPairingsManager === "function" &&
            typeof syncPairingsDialogOpen === "function" &&
            syncPairingsDialogOpen()) {
          renderSyncPairingsManager();
        }
      } else if (m.opRemoved) {
        delete state.ops[m.opRemoved.opId];
        if (opsQueueDialog.open) renderOpsQueueBody();
        refreshOpsQButton();
        refreshFooterActivityDots();
      }
    }
  }
  if (ev.progress && ev.progressOpId) {
    const op = state.ops[ev.progressOpId];
    if (op) op.progress = ev.progress;
  }
  if (ev.prompt) {
    handlePrompt(ev.prompt);
  }
  scheduleRender();
}

// --- ops prompt handler (overwrite conflicts, etc.) ---------------------
// The daemon's ops engine sends a PromptRequest ServerEvent whenever a
// worker hits an ambiguous condition (currently just file overwrite
// conflicts). Any attached renderer can answer via AnswerPrompt — first
// answer wins. If no renderer answers within 5 min the worker gives up.
const overwriteDialog      = document.getElementById("overwrite-dialog");
const overwriteBody        = document.getElementById("overwrite-body");
const overwriteRenameRow   = document.getElementById("overwrite-rename-row");
const overwriteRenameInput = document.getElementById("overwrite-rename-input");
const overwriteBtns = {
  overwrite:     document.getElementById("overwrite-overwrite"),
  overwriteAll:  document.getElementById("overwrite-overwrite-all"),
  rename:        document.getElementById("overwrite-rename"),
  skip:          document.getElementById("overwrite-skip"),
  skipAll:       document.getElementById("overwrite-skip-all"),
  cancel:        document.getElementById("overwrite-cancel"),
};

// formatPromptTime renders a wire ISO-8601 timestamp as "YYYY-MM-DD
// HH:MM" in the viewer's local timezone. Empty / missing values become
// an em dash so the prompt table stays column-aligned.
function formatPromptTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// pad right-pads s with spaces up to width. Used to align the
// size/created/modified columns in the overwrite prompt body.
function pad(s, width) {
  s = String(s);
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

async function answerPrompt(promptId, kind, extras = {}) {
  try {
    await callUnary("AnswerPrompt", {
      promptId,
      answer: kind,
      renameTo:  extras.renameTo  || "",
      textInput: extras.textInput || "",
    });
  } catch (e) {
    console.debug("AnswerPrompt:", e.message);
  }
}

async function handleTextInputPrompt(prompt) {
  const p = prompt.textInput || {};
  const value = await promptName(p.title || "Input", "", {
    message: p.message || "",
    secret:  !!p.secret,
  });
  if (value === null) {
    answerPrompt(prompt.promptId, "PROMPT_ANSWER_CANCEL");
    return;
  }
  answerPrompt(prompt.promptId, "PROMPT_ANSWER_TEXT", { textInput: value });
}

function handlePrompt(prompt) {
  if (prompt.kind === "PROMPT_KIND_TEXT_INPUT") {
    handleTextInputPrompt(prompt);
    return;
  }
  // Only other kind we currently model is the overwrite conflict. Ignore
  // anything else gracefully so future kinds don't blow up the UI.
  if (prompt.kind !== "PROMPT_KIND_OVERWRITE_CONFLICT" || !prompt.overwrite) return;
  const ow = prompt.overwrite;
  const existing = ow.existing || {};
  const incoming = ow.incoming || {};
  const name = existing.name || incoming.name || "";
  // Two aligned columns so the user can compare size / created /
  // modified side-by-side. "—" is shown when a timestamp is missing
  // (e.g. the filesystem doesn't track birth time).
  const rows = [
    ["Size",     humanSize(parseInt(existing.size || "0", 10)), humanSize(parseInt(incoming.size || "0", 10))],
    ["Created",  formatPromptTime(existing.createTime),          formatPromptTime(incoming.createTime)],
    ["Modified", formatPromptTime(existing.modTime),             formatPromptTime(incoming.modTime)],
  ];
  const labelW = 10, colW = 22;
  const header = `"${name}" already exists.\n\n` +
    pad("", labelW) + pad("Existing", colW) + "Incoming\n";
  const table = rows.map(([lbl, a, b]) =>
    pad(lbl + ":", labelW) + pad(a, colW) + b
  ).join("\n");
  overwriteBody.textContent = header + table;
  overwriteRenameRow.style.display = "none";
  overwriteRenameInput.value = name;

  let settled = false;
  const answer = (kind, renameTo) => {
    if (settled) return;
    settled = true;
    Object.values(overwriteBtns).forEach(b => (b.onclick = null));
    overwriteDialog.close();
    answerPrompt(prompt.promptId, kind, { renameTo });
  };
  overwriteBtns.overwrite.onclick    = () => answer("PROMPT_ANSWER_OVERWRITE");
  overwriteBtns.overwriteAll.onclick = () => answer("PROMPT_ANSWER_OVERWRITE_ALL");
  overwriteBtns.skip.onclick         = () => answer("PROMPT_ANSWER_SKIP");
  overwriteBtns.skipAll.onclick      = () => answer("PROMPT_ANSWER_SKIP_ALL");
  overwriteBtns.cancel.onclick       = () => answer("PROMPT_ANSWER_CANCEL");
  overwriteBtns.rename.onclick = () => {
    // Two-stage: first click reveals the rename input; second click
    // submits the typed value. Cancel / other answers dismiss normally.
    if (overwriteRenameRow.style.display === "none") {
      overwriteRenameRow.style.display = "block";
      overwriteRenameInput.focus();
      overwriteRenameInput.select();
      return;
    }
    const name = overwriteRenameInput.value.trim();
    if (!name) return;
    answer("PROMPT_ANSWER_RENAME", name);
  };
  overwriteDialog.addEventListener("cancel", (ev) => {
    // Esc on a <dialog> normally closes it; treat that as SKIP so the
    // worker doesn't block waiting for a real answer.
    ev.preventDefault();
    answer("PROMPT_ANSWER_SKIP");
  }, { once: true });

  overwriteDialog.showModal();
  setTimeout(() => overwriteBtns.overwrite.focus(), 0);
}

// --- UI -------------------------------------------------------------------
// activePane is derived from shared state; mutations go through setActivePane
// which RPCs the daemon. Never assign to this — use setActivePane(id).
Object.defineProperty(window, "activePane", {
  get() { return state.activePane || "left"; },
});

async function setActivePane(paneId) {
  if (paneId !== "left" && paneId !== "right") return;
  if ((state.activePane || "left") === paneId) return;
  try { await callUnary("SetActivePane", { activePane: paneId }); }
  catch (err) { console.debug("SetActivePane:", err.message); }
}

const entries      = { left: [], right: [] };
// entriesByTab caches the latest reloadPane result per tab so switching
// the active tab restores its previous listing instantly instead of
// flashing the old tab's contents and re-fetching. Keyed by tabId; the
// outer map is keyed by paneId. Cleared per-tab when the daemon notifies
// us of a state change that invalidates the listing (cwd / filter /
// search / hidden-files toggles all reload, which writes a fresh entry).
const entriesByTab = { left: {}, right: {} };

// cacheActiveTabEntries snapshots the current entries[paneId] under the
// active tab's id. Called at the end of every reloadPane branch.
function cacheActiveTabEntries(paneId) {
  const t = activeTab(paneId);
  if (!t) return;
  entriesByTab[paneId][t.tabId] = entries[paneId];
}

// restorePaneFromCache swaps entries[paneId] to the cached snapshot for
// the currently-active tab and renders. Returns true on cache hit.
function restorePaneFromCache(paneId) {
  const t = activeTab(paneId);
  if (!t) return false;
  const cached = entriesByTab[paneId][t.tabId];
  if (!cached) return false;
  entries[paneId] = cached;
  render();
  return true;
}

// entryKey returns the cursor/selection identifier for an entry. Plain
// directory listings use the basename (filesystem-unique). Search results
// can have multiple entries sharing a basename across subdirectories, so
// they identify themselves by the relative path the daemon attaches as
// __searchRelPath — that's unique within a single search response and lets
// arrow-key nav / multi-select target each row individually.
function entryKey(e) {
  if (!e) return "";
  return e.__searchRelPath || e.name;
}

// Returns the index of the currently-cursored row for a pane. Falls back to 0
// when no cursor is set (or the cursored entry no longer exists in the list).
function cursorIndex(paneId) {
  const t = activeTab(paneId);
  const name = t && t.cursorName;
  if (!name) return 0;
  const idx = entries[paneId].findIndex(e => entryKey(e) === name);
  return idx < 0 ? 0 : idx;
}

function setCursor(paneId, name) {
  const t = activeTab(paneId);
  if (!t) return;
  if (t.cursorName === name) return;
  // Optimistic update: paint the cursor move now, before the RPC round-trip.
  // The daemon's PaneTabCursorChanged echo is harmless — the early-return
  // above turns the second renderCursorOnly into a no-op. Without this,
  // holding ArrowDown on a 9k-row directory queues one full JS→web→daemon→
  // web→JS round-trip per keystroke before any pixel moves and the cursor
  // visibly stutters behind the keys.
  t.cursorName = name;
  renderCursorOnly(paneId);
  callUnary("SetTabCursor", { paneId, tabId: t.tabId, cursorName: name })
    .catch(err => console.debug("SetTabCursor:", err.message));
}

// --- multi-selection ------------------------------------------------------
function currentSelection(paneId) {
  const t = activeTab(paneId);
  const names = (t && t.selectedNames) || [];
  return { set: new Set(names), list: names };
}

async function setSelection(paneId, names) {
  const t = activeTab(paneId);
  if (!t) return;
  try {
    await callUnary("SetTabSelection", { paneId, tabId: t.tabId, selectedNames: names });
  } catch (err) { console.debug("SetTabSelection:", err.message); }
}

function toggleSelection(paneId, key) {
  const { set } = currentSelection(paneId);
  if (set.has(key)) set.delete(key); else set.add(key);
  // Preserve on-screen order.
  const out = entries[paneId].filter(e => set.has(entryKey(e)) && !e.__parent).map(entryKey);
  setSelection(paneId, out);
}

const shiftAnchor = { left: "", right: "" };

function extendSelection(paneId, key) {
  if (!shiftAnchor[paneId]) shiftAnchor[paneId] = key;
  const anchor = shiftAnchor[paneId];
  const list = entries[paneId];
  const a = list.findIndex(e => entryKey(e) === anchor);
  const b = list.findIndex(e => entryKey(e) === key);
  if (a < 0 || b < 0) return;
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const out = [];
  for (let i = lo; i <= hi; i++) if (!list[i].__parent) out.push(entryKey(list[i]));
  setSelection(paneId, out);
}

function moveCursor(paneId, delta) {
  const list = entries[paneId];
  if (!list.length) return;
  let next = cursorIndex(paneId) + delta;
  if (next < 0) next = 0;
  if (next >= list.length) next = list.length - 1;
  setCursor(paneId, entryKey(list[next]));
}

function activeTab(paneId) {
  const p = state.panes[paneId];
  if (!p) return null;
  return (p.tabs || []).find(t => t.tabId === p.activeTabId) || null;
}

function cwdTitle(cwd) {
  if (!cwd || !cwd.path) return "";
  // Archive-style schemes embed a "!" delimiter between the container
  // path and the in-archive remote (zip:/foo.zip!/inside, http://srv/dir!/file).
  // Treat that delimiter as a directory boundary so titles at the
  // mount root don't render as "files!" or similar artefacts.
  let p = cwd.path;
  if (usesArchiveSeparator(cwd.scheme)) {
    p = p.replace(/!\/?/g, "/");
  }
  // Trim trailing slashes except root.
  let end = p.length;
  while (end > 1 && p[end - 1] === "/") end--;
  const i = p.lastIndexOf("/", end - 1);
  if (i < 0) return p.slice(0, end);
  if (i === end - 1) return p.slice(0, end);
  return p.slice(i + 1, end);
}

// usesArchiveSeparator returns true for schemes whose VPath shape uses
// "!" to delimit the container path from the inside-the-container
// remote (the archive plugins and the read-only HTTP autoindex
// plugin). Other schemes treat "!" as a literal filename character.
function usesArchiveSeparator(scheme) {
  switch (scheme) {
    case "zip": case "tar": case "7z": case "rar": case "iso":
    case "http":
      return true;
    default:
      return false;
  }
}

function canAscend(cwd) {
  if (!cwd) return false;
  const p = typeof cwd === "string" ? cwd : (cwd.path || "");
  const scheme = typeof cwd === "string" ? "file" : (cwd.scheme || "file");
  if (!p) return false;
  if (p === "/") return false;
  // Windows drive root: "/C:" or "/C:/"
  if (/^\/[A-Za-z]:\/?$/.test(p)) return false;
  // SFTP alias root: "/<alias>" or "/<alias>/" — nothing meaningful above it.
  if (scheme === "sftp" && /^\/[^/]+\/?$/.test(p)) return false;
  return true;
}

// relativeUnder returns entryPath expressed relative to rootPath, using
// POSIX separators. When entryPath doesn't live under rootPath the
// absolute path is returned unchanged (shouldn't happen with
// SearchEntries output, but keeps the UI honest if it does).
function relativeUnder(rootPath, entryPath) {
  if (!rootPath || !entryPath) return entryPath || "";
  let r = rootPath;
  if (!r.endsWith("/")) r += "/";
  if (entryPath === rootPath) return "";
  if (entryPath.startsWith(r)) return entryPath.slice(r.length);
  return entryPath;
}

// --- xterm.js integration -------------------------------------------------
//
// Every terminal tab in any pane gets its own xterm instance, keyed by
// the session id. The pane's .term-host holds an absolute-positioned
// .term-wrap per session; only the wrap matching the pane's active
// terminal tab carries the `active` class and becomes visible. This
// way multiple terminal tabs in the same pane stay alive side by side
// and switching between them is free.
const terms = Object.create(null); // sessionId -> { paneId, wrap, term, fit, banner, ws, backoff, closed, activity }

function syncTerminal(paneId, tab) {
  const host = document.getElementById(`term-${paneId}`);
  if (!host) return;
  const wantedSid = tab ? tab.terminalSessionId : null;

  // Flip the `active` class on every wrap that belongs to this pane
  // so only the one matching the active tab is visible. Only the
  // TRANSITION to active triggers the heavy fit/refresh/focus path —
  // re-running it on every render (which fires 3× per click when
  // setSelection / setCursor / setActivePane round-trip back) was
  // the main cause of slow row-clicks while a terminal was open.
  for (const sid in terms) {
    const e = terms[sid];
    if (e.paneId !== paneId) continue;
    const isActive = sid === wantedSid;
    const wasActive = e.wrap.classList.contains("active");
    e.wrap.classList.toggle("active", isActive);
    if (isActive) {
      e.activity = 0; // reading the buffer = marking as read
      if (!wasActive) fitTerminalEntry(e);
    }
  }
  if (!wantedSid) return;
  // Already have an instance for this session — nothing to build.
  if (terms[wantedSid]) return;

  // Fresh per-session xterm instance. Each session lives in its own
  // absolutely-positioned wrap inside the pane's host; the banner
  // overlays the xterm for session-died / reconnecting messages.
  // WebGL addon intentionally NOT used: xterm's WebGL renderer does
  // not multiplex cleanly across tabs — creating a second WebGL
  // terminal evicts the first context, and both break silently. The
  // default canvas renderer handles multi-instance and tab-switches
  // reliably; clearTextureAtlas() on reveal still avoids the stale-
  // atlas bug there.
  const Term           = window.Terminal;
  const FitAddon       = (window.FitAddon       && window.FitAddon.FitAddon)             || null;
  const Unicode11Addon = (window.Unicode11Addon && window.Unicode11Addon.Unicode11Addon) || null;
  const WebLinksAddon  = (window.WebLinksAddon  && window.WebLinksAddon.WebLinksAddon)   || null;
  if (!Term) { console.error("xterm.js missing"); return; }
  const wrap = document.createElement("div");
  wrap.className = "term-wrap active";
  wrap.dataset.sessionId = wantedSid;
  const termDiv = document.createElement("div");
  termDiv.className = "term-canvas";
  const banner = document.createElement("div");
  banner.className = "term-banner";
  banner.hidden = true;
  wrap.appendChild(termDiv);
  wrap.appendChild(banner);
  host.appendChild(wrap);

  const term = new Term({
    fontFamily: '"Mononoki", ui-monospace, monospace',
    fontSize: 13,
    theme: { background: "#000000" },
    cursorBlink: true,
    scrollback: 2000,
    allowProposedApi: true,
  });
  const fit = FitAddon ? new FitAddon() : null;
  if (fit) term.loadAddon(fit);
  // Unicode11 corrects the width of emoji / CJK characters so the
  // cursor tracks with the shell's measurements. Loaded before open
  // because xterm caches the width-resolver on first draw.
  if (Unicode11Addon) {
    try {
      term.loadAddon(new Unicode11Addon());
      if (term.unicode && term.unicode.activeVersion !== "11") {
        term.unicode.activeVersion = "11";
      }
    } catch (e) { console.debug("unicode11 addon:", e && e.message); }
  }
  // WebLinks makes URLs in the buffer clickable (opens a new tab).
  if (WebLinksAddon) {
    try { term.loadAddon(new WebLinksAddon()); }
    catch (e) { console.debug("web-links addon:", e && e.message); }
  }
  term.open(termDiv);
  if (fit) { try { fit.fit(); } catch {} }

  const entry = {
    sessionId: wantedSid,
    paneId,
    wrap, term, fit, banner,
    ws: null,
    backoff: 500,          // ms; doubles on each reconnect up to 10s
    closed: false,         // true once the daemon told us the session is dead
    activity: 0,           // unread-output counter for the bell/activity indicator
  };
  terms[wantedSid] = entry;

  connectTerminalWS(entry);
  // Clicking anywhere in the terminal also sets this pane as active
  // so the keymap routes subsequent keystrokes to xterm — without
  // this the user has to click the tab button (or press Tab) after
  // coming back from the other pane's file list.
  wrap.addEventListener("mousedown", () => setActivePane(entry.paneId));

  // Terminal-scope shortcuts. ONLY our own shortcut branches call
  // stopPropagation; anything else falls through so xterm's own
  // textarea listeners still receive the keystroke (capture-phase
  // stopPropagation would skip the target phase and break Backspace,
  // Enter, arrow keys, etc.). Commander's document-level handler
  // bails on TEXTAREA targets, so there's no leak either way.
  termDiv.addEventListener("keydown", (ev) => {
    if (!termDiv.contains(document.activeElement)) return;
    // Copy: Ctrl+Shift+C — selection → commander clipboard (text)
    // AND the native OS clipboard. Commander's Clipboard now carries
    // a text field so terminal selections travel with the same
    // mechanism used for file copy/cut.
    if (ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey && (ev.key === "C" || ev.key === "c")) {
      const sel = term.getSelection();
      if (sel) {
        ev.preventDefault();
        ev.stopPropagation();
        callUnary("SetClipboard", { clipboard: { mode: "MODE_COPY", text: sel } })
          .catch(() => {});
        if (navigator.clipboard) navigator.clipboard.writeText(sel).catch(() => {});
      }
      return;
    }
    // Paste: Ctrl+Shift+V — prefer commander clipboard text, fall
    // back to the OS clipboard. Bytes are forwarded to the PTY.
    if (ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey && (ev.key === "V" || ev.key === "v")) {
      ev.preventDefault();
      ev.stopPropagation();
      pasteIntoTerminal(entry);
      return;
    }
    // All other keys: DO NOT stop propagation — xterm's own textarea
    // listeners still need to see them. Commander's document handler
    // bails on TEXTAREA, and the text-input guard blurs this textarea
    // when the active pane is a file pane, so nothing else fights us.
  }, true);
  // Any key after the session died dismisses the banner (closes tab).
  termDiv.addEventListener("keydown", (ev) => {
    if (!entry.closed) return;
    ev.preventDefault();
    ev.stopPropagation();
    closeTerminalTab(entry.sessionId);
  });

  // Drag-and-drop integration: rows in the file list set
  // `application/x-commander-paths` on their drag data (JSON-encoded
  // VPath array). When the drop lands on a terminal wrap we paste
  // shell-quoted paths separated by spaces, so the user can drag a
  // file from the pane into their shell prompt.
  wrap.addEventListener("dragover", (ev) => {
    if (ev.dataTransfer && ev.dataTransfer.types.includes("application/x-commander-paths")) {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = "copy";
    }
  });
  wrap.addEventListener("drop", (ev) => {
    const raw = ev.dataTransfer && ev.dataTransfer.getData("application/x-commander-paths");
    if (!raw) return;
    ev.preventDefault();
    let paths = [];
    try { paths = JSON.parse(raw); } catch { return; }
    if (!paths.length) return;
    // Prompt at the drop point: either just paste the (local) path as
    // text, or have the daemon transfer the file (scp for SSH, no-op
    // for local) and paste the result. Never auto-transfer — the
    // user may not want to push bytes over the wire implicitly.
    const pasteFullPath = () => {
      const text = paths.map(p => shellQuote((p && p.path) || "")).filter(Boolean).join(" ");
      if (text && entry.ws && entry.ws.readyState === WebSocket.OPEN) {
        entry.ws.send(text + " ");
      }
    };
    const pasteNameOnly = () => {
      const text = paths.map(p => {
        const full = (p && p.path) || "";
        const slash = full.lastIndexOf("/");
        return shellQuote(slash >= 0 ? full.slice(slash + 1) : full);
      }).filter(Boolean).join(" ");
      if (text && entry.ws && entry.ws.readyState === WebSocket.OPEN) {
        entry.ws.send(text + " ");
      }
    };
    const copyAndPaste = async () => {
      // Modal progress dialog — the banner was half-clipped at the
      // bottom of the terminal, easy to miss and impossible to see
      // if the terminal was in alt-screen mode. A real dialog sits
      // above everything with a clear spinner + file list.
      const dlg      = document.getElementById("upload-dialog");
      const msgEl    = document.getElementById("upload-dialog-msg");
      const filesEl  = document.getElementById("upload-dialog-files");
      if (dlg && filesEl) {
        filesEl.replaceChildren(...paths.map(p => {
          const li = document.createElement("li");
          li.textContent = (p && p.path) || "";
          return li;
        }));
        msgEl.textContent = `Transferring ${paths.length} file${paths.length === 1 ? "" : "s"}…`;
        if (typeof dlg.showModal === "function") dlg.showModal();
        else dlg.open = true;
      }
      try {
        // Fire-and-verify upload. Intentionally don't paste the
        // remote name into the shell — the user can tab-complete on
        // their own and we avoid injecting unexpected bytes into a
        // running command.
        await callUnary("UploadToTerminal", {
          sessionId: entry.sessionId,
          localPaths: paths,
        });
      } catch (err) {
        showInfo("upload failed: " + err.message);
      } finally {
        if (dlg && dlg.open) dlg.close();
      }
    };
    showCtxMenu(ev.clientX, ev.clientY, [
      { label: "paste name only", iconId: "icon-paste",    onClick: pasteNameOnly },
      { label: "paste full path", iconId: "icon-paste",    onClick: pasteFullPath },
      { label: "upload file",     iconId: "icon-arrow-up", onClick: copyAndPaste  },
    ]);
  });

  // Right-click inside the terminal pops commander's own context
  // menu with the usual terminal actions. Capture phase so xterm's
  // internal textarea target doesn't get the default browser menu.
  wrap.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const hasSelection = !!term.getSelection();
    showCtxMenu(ev.clientX, ev.clientY, [
      {
        label: "copy",
        iconId: "icon-copy",
        disabled: !hasSelection,
        onClick: () => {
          const sel = term.getSelection();
          if (!sel) return;
          callUnary("SetClipboard", { clipboard: { mode: "MODE_COPY", text: sel } })
            .catch(() => {});
          if (navigator.clipboard) navigator.clipboard.writeText(sel).catch(() => {});
        },
      },
      {
        label: "paste",
        iconId: "icon-paste",
        onClick: () => pasteIntoTerminal(entry),
      },
      { separator: true },
      {
        label: "clear scrollback",
        iconId: "icon-trash",
        onClick: () => { try { term.clear(); } catch {} },
      },
      {
        label: "close terminal",
        iconId: "icon-close",
        onClick: () => closeTerminalTab(entry.sessionId),
      },
    ]);
  }, true);

  term.onData((d) => {
    if (entry.ws && entry.ws.readyState === WebSocket.OPEN) entry.ws.send(d);
  });
  term.onResize(({ cols, rows }) => { debouncedResize(entry, cols, rows); });
  // Activity indicator: mark the owning tab unread whenever output
  // arrives while the tab is in the background. Flipping 0 → 1 once
  // is enough — additional chunks don't re-render the tab bar.
  const markUnread = () => {
    if (entry.wrap.classList.contains("active")) return;
    if (entry.activity === 0) {
      entry.activity = 1;
      render();
    }
  };
  if (typeof term.onWriteParsed === "function") term.onWriteParsed(markUnread);
  if (typeof term.onBell === "function")        term.onBell(markUnread);
  // OSC 0 / OSC 2 "set window title" — shells emit these for the
  // current command or host; propagate to the shared tab title so
  // every renderer sees the live name.
  term.onTitleChange((t) => {
    if (!t) return;
    callUnary("SetTabTitle", { paneId: entry.paneId, tabId: tabIdForSession(entry.sessionId), title: t })
      .catch(() => {});
  });

  // Kick an initial fit once the wrap has its final box size.
  setTimeout(() => fitTerminalEntry(entry), 0);
}

// Debounce resize-RPCs: xterm fires onResize per-column while the user
// drags the window; we coalesce to one RPC ~100ms after the last
// change so the daemon doesn't get hammered with SIGWINCHes.
const _resizeTimers = Object.create(null);
function debouncedResize(entry, cols, rows) {
  clearTimeout(_resizeTimers[entry.sessionId]);
  _resizeTimers[entry.sessionId] = setTimeout(() => {
    callUnary("ResizeTerminal", { sessionId: entry.sessionId, cols, rows })
      .catch(() => {});
  }, 100);
}

// connectTerminalWS opens (or re-opens) the WebSocket bound to the
// session and wires it to the entry's xterm. On abnormal close we
// back off and retry; on normal close with a code message we show
// the session-died banner.
function connectTerminalWS(entry) {
  if (entry.closed) return;
  const wsProto = location.protocol === "https:" ? "wss" : "ws";
  // Subprotocols: "commander.terminal.v1" is echoed by the daemon to
  // complete the handshake. Auth is via the Authorization header
  // injected server-side by commander-web's proxy.
  const ws = new WebSocket(
    `${wsProto}://${location.host}/ws/terminal/${entry.sessionId}`,
    ["commander.terminal.v1"],
  );
  ws.binaryType = "arraybuffer";
  entry.ws = ws;
  if (entry.banner) entry.banner.hidden = true;

  ws.onopen = () => {
    entry.backoff = 500; // reset backoff on success
    // Force a resize so the PTY has the same dimensions the xterm
    // thinks it's showing — useful after a reconnect where cols/rows
    // may be out of sync.
    if (entry.term && entry.term.cols && entry.term.rows) {
      callUnary("ResizeTerminal", {
        sessionId: entry.sessionId,
        cols: entry.term.cols,
        rows: entry.term.rows,
      }).catch(() => {});
    }
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data === "string") entry.term.write(ev.data);
    else entry.term.write(new Uint8Array(ev.data));
  };
  ws.onclose = (ev) => {
    // CloseNormalClosure (1000) carrying a "exited with code N"
    // reason = the daemon says the PTY child exited. Don't reconnect;
    // show the banner and wait for the user to dismiss it.
    if (ev.code === 1000) {
      const reason = ev.reason || "session closed";
      showSessionEnded(entry, reason);
      return;
    }
    // 1005 (no status) and 1006 (abnormal) = network or daemon blip.
    // Back off and retry up to ~10s cap.
    if (entry.closed) return;
    const delay = Math.min(entry.backoff, 10_000);
    entry.backoff = Math.min(entry.backoff * 2, 10_000);
    showReconnecting(entry, delay);
    setTimeout(() => connectTerminalWS(entry), delay);
  };
  ws.onerror = () => { /* onclose handles the follow-up */ };
}

function showSessionEnded(entry, reason) {
  entry.closed = true;
  if (!entry.banner) return;
  entry.banner.textContent = `[${reason}] — press any key to close`;
  entry.banner.hidden = false;
}

function showReconnecting(entry, delayMs) {
  if (!entry.banner) return;
  entry.banner.textContent = `connection lost — reconnecting in ${Math.round(delayMs / 1000)}s`;
  entry.banner.hidden = false;
}

// Cached user home for tilde expansion. Populated lazily on first
// use (and retried on failure) so we don't block renderer startup.
let _homePathCache = null;
let _daemonOSCache = "";
async function userHomePath() {
  if (_homePathCache) return _homePathCache;
  try {
    const res = await callUnary("GetUserHome", {});
    _homePathCache = (res && res.home && res.home.path) || "";
    _daemonOSCache = (res && res.os) || "";
  } catch { _homePathCache = ""; }
  return _homePathCache;
}

// daemonOS returns the runtime.GOOS the commanderd is running on
// ("linux" / "darwin" / "windows"). Cached after the first GetUserHome
// round-trip; "" until that resolves. Renderers gate platform-specific
// affordances (Windows drive-listing button, etc.) on this.
function daemonOS() { return _daemonOSCache; }

// expandUserPath replaces a leading "~" or "~/" with the user's home
// directory. Anything else passes through unchanged. Used by the
// "CD into" prompt so shell-style paths work without users having
// to type their full home path.
async function expandUserPath(p) {
  if (!p) return p;
  if (p === "~")        return (await userHomePath()) || p;
  if (p.startsWith("~/")) {
    const home = await userHomePath();
    return home ? home + p.slice(1) : p;
  }
  return p;
}

// shellQuote wraps a string in POSIX-shell single quotes, escaping any
// embedded single quotes. Paths with spaces, parens, or shell glob
// chars survive the paste into the terminal without surprising the
// shell's tokenizer.
function shellQuote(s) {
  if (!s) return "";
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s; // no quoting needed
  return "'" + s.replace(/'/g, `'\\''`) + "'";
}

// pasteIntoTerminal injects text from the commander clipboard (or the
// browser's native clipboard as a fallback) into the given entry's
// PTY. Used by both the Ctrl+Shift+V shortcut and the right-click
// context-menu "paste" action.
async function pasteIntoTerminal(entry) {
  let text = (state.clipboard && state.clipboard.text) || "";
  if (!text && navigator.clipboard) {
    try { text = await navigator.clipboard.readText(); } catch {}
  }
  if (text && entry.ws && entry.ws.readyState === WebSocket.OPEN) {
    entry.ws.send(text);
  }
}

// tabIdForSession returns the commander tab_id whose terminal session
// matches. Needed by SetTabTitle since OSC title events only know
// about the PTY side, not the tab.
function tabIdForSession(sessionId) {
  const t = terms[sessionId];
  if (!t) return "";
  const pane = state.panes[t.paneId];
  if (!pane) return "";
  const tab = (pane.tabs || []).find(x => x.terminalSessionId === sessionId);
  return tab ? tab.tabId : "";
}

async function closeTerminalTab(sessionId) {
  const t = terms[sessionId];
  if (!t) return;
  // Find the tab id for this session and close it; the daemon tear-
  // down will fire PaneTabRemoved → disposeTerminalBySession.
  const pane = state.panes[t.paneId];
  if (!pane) return;
  const tab = (pane.tabs || []).find(x => x.terminalSessionId === sessionId);
  if (!tab) return;
  try { await callUnary("CloseTab", { paneId: t.paneId, tabId: tab.tabId }); }
  catch (e) { console.debug("CloseTab:", e.message); }
}

function fitTerminalEntry(t) {
  if (!t || !t.fit) return;
  // Two rAFs: the first so the revealed host has laid out (fit reads
  // getBoundingClientRect and would see 0s too early); the second so
  // any resize triggered by fit has flushed before we repaint.
  requestAnimationFrame(() => {
    try { t.fit.fit(); } catch {}
    requestAnimationFrame(() => {
      // clearTextureAtlas forces the renderer to re-rasterize glyphs
      // from the buffer on next paint. Essential under the WebGL
      // addon: the atlas can retain stale pixels while the canvas
      // sits under visibility:hidden, and a plain refresh() won't
      // invalidate them — the visible "garbage on reveal" bug.
      try { t.term.clearTextureAtlas && t.term.clearTextureAtlas(); } catch {}
      try { t.term.refresh(0, t.term.rows - 1); } catch {}
      try { t.term.focus(); } catch {}
      // Force a PTY resize signal even when cols/rows are unchanged —
      // apps in the alt-screen buffer (htop, vim, less) redraw on
      // SIGWINCH, which is the most reliable way to recover from a
      // stale canvas without app-specific repaint keystrokes.
      if (t.sessionId && t.term && t.term.cols && t.term.rows) {
        debouncedResize(t, t.term.cols, t.term.rows);
      }
    });
  });
}

// Called when the daemon tells us a terminal tab went away (PTY
// exited, tab explicitly closed). O(1) on the sessionId map.
function disposeTerminalBySession(sessionId) {
  const t = terms[sessionId];
  if (!t) return;
  t.closed = true;
  try { t.ws && t.ws.close(); } catch {}
  try { t.term && t.term.dispose(); } catch {}
  if (t.wrap && t.wrap.parentNode) t.wrap.parentNode.removeChild(t.wrap);
  delete terms[sessionId];
  clearTimeout(_resizeTimers[sessionId]);
  delete _resizeTimers[sessionId];
}

// Re-fit every live terminal on window resize.
window.addEventListener("resize", () => {
  for (const sid in terms) fitTerminalEntry(terms[sid]);
});

async function reloadPane(paneId) {
  const tab = activeTab(paneId);
  if (!tab) { entries[paneId] = []; cacheActiveTabEntries(paneId); render(); return; }
  // Terminal tabs don't have a cwd to list — the xterm instance is
  // wired separately via syncTerminal. Skip straight to render().
  if (tab.kind === "TAB_KIND_TERMINAL") { entries[paneId] = []; cacheActiveTabEntries(paneId); render(); return; }
  // Search bar active + non-empty query → recursive walk on the daemon.
  // The filter bar and search bar are mutually exclusive (the daemon
  // enforces this), so we don't need to stack filter-text on top.
  // Only auto-fire when the user explicitly initiated a search this
  // session — otherwise opening a fresh tab inheriting a persisted
  // searchBar+query would pop the "Searching for…" overlay before the
  // user has asked for anything.
  if (tab.showSearchBar && (tab.searchQuery || "").length > 0 && searchInitiated[paneId]) {
    const ctrl = showPaneOverlay(paneId, `Searching for "${tab.searchQuery}"…`);
    try {
      const res = await callUnary("SearchEntries", {
        root:          tab.cwd,
        query:         tab.searchQuery,
        caseSensitive: !!tab.searchCaseSensitive,
        includeHidden: !!tab.showHiddenFiles,
        maxResults:    1000,
      }, { signal: ctrl.signal });
      const list = (res.entries || []).map(e => {
        // __searchRelPath becomes the visible text in the Name column so
        // the user can see WHERE each hit came from (subdir/file.txt).
        // name stays untouched so cursor/selection and sort-by-name work
        // against the raw filename.
        const rel = relativeUnder(tab.cwd.path, e.path && e.path.path);
        return { ...e, __searchRelPath: rel };
      });
      entries[paneId] = list;
      sortEntries(paneId);
      cacheActiveTabEntries(paneId);
      render();
    } catch (e) {
      // AbortError is expected when the user cancels — leave the previous
      // listing in place and just stop the spinner.
      if (e.name !== "AbortError") console.error("SearchEntries", e);
    } finally {
      hidePaneOverlay(paneId, ctrl);
    }
    return;
  }
  // Any non-local scheme (sftp / http / s3 / smb / webdav / ftp /
  // gdrive / archive plugins) goes over a plugin process and may
  // take an unbounded time to respond. Block the pane immediately
  // with an overlay so the user can't keep clicking through stale
  // entries while we wait, and route the underlying fetch through
  // an AbortController so the overlay's Cancel button works.
  const scheme = (tab.cwd && tab.cwd.scheme) || "file";
  const remote = scheme !== "file";
  let ctrl = null;
  if (remote) {
    ctrl = showPaneOverlay(paneId, `Loading ${scheme}://…`);
  }
  // Snapshot our own controller so the finally below only hides the
  // overlay if it's still ours (a concurrent reloadPane may have
  // taken it over via the state-stream cwd-changed mutation).
  const myCtrl = ctrl;
  // First List on a restored remote tab will fail because no per-tab
  // plugin instance is running yet for the cwd's stale/missing
  // instance_id. Auto-remount once before giving up so users don't have
  // to reopen tabs by hand after every daemon restart.
  let attempt = 0;
  while (true) {
    try {
      // No signal wired: the overlay's cancel button is hidden and we
      // don't want anything else (state-mutation race, AbortController
      // lifecycle) to silently kill an in-flight remote List.
      const res = await callUnary("ListDir", { path: tab.cwd });
      processListDirResult(res, paneId, tab);
      break;
    } catch (e) {
      const stale = remote && attempt === 0 && isStalePluginError(e);
      if (!stale) {
        if (e.name !== "AbortError") console.error("ListDir", e);
        break;
      }
      attempt++;
      const target = deriveMountTarget(tab.cwd);
      if (!target) {
        console.error("ListDir: stale tab, cannot derive mount target for", tab.cwd);
        break;
      }
      try {
        const mr = await callUnary("MountPluginTarget", { scheme: tab.cwd.scheme, target });
        const newCwd = { scheme: tab.cwd.scheme, path: tab.cwd.path, instanceId: (mr.cwd || mr.mountRoot || {}).instanceId || "" };
        await callUnary("Navigate", { paneId, tabId: tab.tabId, cwd: newCwd });
        // Refresh the local tab reference so the retry uses the new instance_id.
        tab.cwd = newCwd;
        // Loop continues: retry the ListDir against the freshly-mounted instance.
      } catch (mErr) {
        console.error("auto-remount failed:", mErr);
        showInfo(mErr.message);
        break;
      }
    }
  }
  if (remote) hidePaneOverlay(paneId, myCtrl);
  return;
}

// processListDirResult takes a successful ListDir response and pours
// it into the pane state (filtering / sorting / cursor stamping). Kept
// separate so the auto-remount retry path can reuse it cleanly.
function processListDirResult(res, paneId, tab) {
  let list = (res.entries || []).slice();
  if (!tab.showHiddenFiles) {
    list = list.filter(e => !(e.isHidden || e.name.startsWith(".")));
  }
  if (tab.showFilterBar) {
    const q = (tab.filterText || "").toLowerCase();
    if (q) list = list.filter(e => e.name.toLowerCase().includes(q));
  }
  entries[paneId] = list;
  sortEntries(paneId);
  if (canAscend(tab.cwd)) {
    entries[paneId].unshift({ name: "..", isDir: true, size: "0", path: tab.cwd, __parent: true });
  }
  cacheActiveTabEntries(paneId);
  render();
}

// isStalePluginError matches the two errors the daemon's hostedProvider
// returns when a VPath can't be routed to a live plugin instance — empty
// InstanceID (tab predates the per-tab refactor) or stale instance ID
// (saved from a previous daemon process). Used by the auto-remount
// retry path in reloadPane.
function isStalePluginError(e) {
  if (!e || !e.message) return false;
  return e.message.includes("missing plugin InstanceID")
      || e.message.includes("plugin instance ")
      || e.message.includes("is not mounted");
}

// deriveMountTarget reverse-engineers the original "target" string the
// user picked from the Connections Manager menu, given the tab's saved
// cwd. Path shapes vary per scheme — see each plugin's Mount handler
// for the canonical convention. Returns null when the cwd can't be
// reduced to a target (e.g., synthetic file://).
function deriveMountTarget(cwd) {
  if (!cwd || !cwd.scheme || !cwd.path) return null;
  const s = cwd.scheme;
  const p = cwd.path;
  switch (s) {
    case "sftp":
    case "ftp":
    case "s3":
    case "gdrive": {
      // Path shape: /<target>/<remote>. First segment after the leading
      // "/" IS the mount target.
      const stripped = p.replace(/^\/+/, "");
      const i = stripped.indexOf("/");
      return i < 0 ? stripped : stripped.slice(0, i);
    }
    case "smb": {
      // Path shape: /<server>/<share>/<remote>. Target is "//server/share".
      const parts = p.replace(/^\/+/, "").split("/");
      if (parts.length < 2) return null;
      return "//" + parts[0] + "/" + parts[1];
    }
    case "webdav":
    case "http": {
      // Path shape: <url>!<remote>. Target is everything up to the "!".
      const bang = p.indexOf("!");
      return bang >= 0 ? p.slice(0, bang) : null;
    }
    case "zip":
    case "tar":
    case "7z":
    case "rar":
    case "iso": {
      // Archive plugins: target is the on-disk path to the archive
      // file (everything before "!").
      const bang = p.indexOf("!");
      return bang >= 0 ? p.slice(0, bang) : null;
    }
    default:
      return null;
  }
}


// --- path row nav buttons (back / forward / up) --------------------------
async function navBack(paneId) {
  const tab = activeTab(paneId);
  if (!tab) return;
  try { await callUnary("NavigateBack", { paneId, tabId: tab.tabId }); }
  catch (e) { console.debug("NavigateBack:", e.message); }
}
async function navForward(paneId) {
  const tab = activeTab(paneId);
  if (!tab) return;
  try { await callUnary("NavigateForward", { paneId, tabId: tab.tabId }); }
  catch (e) { console.debug("NavigateForward:", e.message); }
}

// attachHistoryLongPress wires pointer-down / pointer-up on a nav
// button so that holding for 400ms pops the pane's cwd history menu
// (back direction shows entries prior to current, forward shows the
// ones after). Picking an entry calls NavigateHistory which truncates
// the history to that level — no stale forward stack left over.
function attachHistoryLongPress(btn, paneId, direction) {
  const LONG_MS = 400;
  let timer = null;
  let longFired = false;
  btn.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return; // only the primary button
    longFired = false;
    timer = setTimeout(() => {
      longFired = true;
      timer = null;
      openHistoryMenu(btn, paneId, direction);
    }, LONG_MS);
  });
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  btn.addEventListener("pointerup",    cancel);
  btn.addEventListener("pointerleave", cancel);
  btn.addEventListener("pointercancel", cancel);
  // Suppress the plain-click onclick if the long-press already fired.
  btn.addEventListener("click", (ev) => { if (longFired) { ev.preventDefault(); ev.stopImmediatePropagation(); longFired = false; } }, true);
  // Right-click on a nav button also opens the menu — a faster path
  // for desktop users who don't want to hold.
  btn.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    openHistoryMenu(btn, paneId, direction);
  });
}

function openHistoryMenu(anchor, paneId, direction) {
  const tab = activeTab(paneId);
  if (!tab) return;
  const hist = tab.history || [];
  const idx  = tab.historyIndex || 0;
  // back-direction: [0..idx-1] reversed so most-recent-previous is at
  // the top. forward-direction: [idx+1..end] in chronological order.
  const items = [];
  if (direction === "back") {
    for (let i = idx - 1; i >= 0; i--) {
      items.push(historyMenuItem(paneId, tab.tabId, i, hist[i]));
    }
  } else {
    for (let i = idx + 1; i < hist.length; i++) {
      items.push(historyMenuItem(paneId, tab.tabId, i, hist[i]));
    }
  }
  if (items.length === 0) items.push({ label: "(no entries)", disabled: true, onClick: () => {} });
  const r = anchor.getBoundingClientRect();
  showCtxMenu(r.left, r.bottom, items);
}

function historyMenuItem(paneId, tabId, index, vpath) {
  const p = (vpath && vpath.path) || "";
  return {
    label: p || "(unknown)",
    iconId: "icon-folder",
    onClick: async () => {
      try { await callUnary("NavigateHistory", { paneId, tabId, index }); }
      catch (e) { showInfo(e.message); }
    },
  };
}

function syncNavButtons(paneId) {
  const tab = activeTab(paneId);
  const idx = tab && typeof tab.historyIndex === "number" ? tab.historyIndex : 0;
  const len = tab && tab.history ? tab.history.length : 0;
  const back = document.getElementById(`nav-back-${paneId}`);
  const fwd  = document.getElementById(`nav-forward-${paneId}`);
  const up   = document.getElementById(`nav-up-${paneId}`);
  // Use a class instead of the `disabled` attribute: disabled buttons
  // don't dispatch pointerdown/contextmenu, which breaks the long-
  // press history menu. The class handles the visual dim while click
  // handlers below gate navigation on the same flag.
  if (back) back.classList.toggle("nav-inactive", idx <= 0);
  if (fwd)  fwd.classList.toggle("nav-inactive", idx >= len - 1);
  if (up)   up.classList.toggle("nav-inactive",  !(tab && canAscend(tab.cwd)));
}

for (const paneId of ["left", "right"]) {
  const backBtn = document.getElementById(`nav-back-${paneId}`);
  const fwdBtn  = document.getElementById(`nav-forward-${paneId}`);
  const upBtn   = document.getElementById(`nav-up-${paneId}`);
  const gateClick = (btn, fn) => { btn.onclick = () => { if (!btn.classList.contains("nav-inactive")) fn(); }; };
  gateClick(backBtn, () => navBack(paneId));
  gateClick(fwdBtn,  () => navForward(paneId));
  gateClick(upBtn,   () => ascend(paneId));
  attachHistoryLongPress(backBtn, paneId, "back");
  attachHistoryLongPress(fwdBtn,  paneId, "forward");
  document.getElementById(`nav-refresh-${paneId}`).onclick = () => reloadPane(paneId);
  // Right-click on the full-path header: quick actions for the cwd —
  // copy-to-clipboard or jump into an arbitrary path via prompt.
  const hdr = document.getElementById(`hdr-${paneId}`);
  if (hdr) hdr.oncontextmenu = (ev) => {
    ev.preventDefault();
    setActivePane(paneId);
    const tab = activeTab(paneId);
    const curPath = (tab && tab.cwd && tab.cwd.path) || "";
    const items = [
      {
        label: "copy",
        iconId: "icon-copy",
        disabled: !curPath,
        onClick: async () => {
          try { await navigator.clipboard.writeText(curPath); }
          catch (e) { showInfo("copy failed: " + e.message); }
        },
      },
      {
        label: "CD into…",
        iconId: "icon-folder",
        onClick: async () => {
          const t = activeTab(paneId);
          if (!t) return;
          const target = await promptName("CD into folder", (t.cwd && t.cwd.path) || "");
          if (!target) return;
          try {
            await callUnary("Navigate", { paneId, tabId: t.tabId, cwd: { scheme: "file", path: await expandUserPath(target) } });
            reloadPane(paneId);
          } catch (e) { showInfo(e.message); }
        },
      },
    ];
    showCtxMenu(ev.clientX, ev.clientY, items);
  };
}

// --- per-pane toolbar ------------------------------------------------------
function iconBtn(iconId, title) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "tool";
  b.title = title;
  b.innerHTML = `<svg><use href="#${iconId}"/></svg>`;
  return b;
}

function syncPaneToolbar(paneId) {
  const tab = activeTab(paneId);
  const bar = document.getElementById(`toolbar-${paneId}`);
  if (!bar) return;
  const readOnly = !!(tab && isReadOnlyCwd(tab.cwd));
  const pasteable = !!(state.clipboard && state.clipboard.paths && state.clipboard.paths.length);
  const hiddenOn = !!(tab && tab.showHiddenFiles);
  const filterOn = !!(tab && tab.showFilterBar);
  const searchOn = !!(tab && tab.showSearchBar);

  // Mirror the read-only state to the pane's path-row + toolbar so CSS
  // can paint a dark-orange bar and visually quarantine writes.
  const pathRow = document.getElementById(`path-row-${paneId}`);
  if (pathRow) pathRow.classList.toggle("read-only", readOnly);
  bar.classList.toggle("read-only", readOnly);

  const hidden = iconBtn(hiddenOn ? "icon-eye" : "icon-eye-off", "Hidden Files");
  hidden.classList.toggle("active", hiddenOn);
  hidden.onclick = async () => {
    if (!tab) return;
    try { await callUnary("SetTabShowHiddenFiles", { paneId, tabId: tab.tabId, value: !hiddenOn }); }
    catch (e) { console.debug(e.message); }
  };

  const filter = iconBtn("icon-funnel", "Filter Bar");
  filter.classList.toggle("active", filterOn);
  filter.onclick = async () => {
    if (!tab) return;
    try {
      // Opening the filter from off resets any leftover query so the user
      // starts from scratch — closing+reopening shouldn't surprise them
      // with the previous filter still applied.
      if (!filterOn && (tab.filterText || "") !== "") {
        await callUnary("SetTabFilter", { paneId, tabId: tab.tabId, filterText: "" });
      }
      await callUnary("SetTabShowFilterBar", { paneId, tabId: tab.tabId, value: !filterOn });
    } catch (e) { console.debug(e.message); }
  };

  const search = iconBtn("icon-search", "Search Bar");
  search.classList.toggle("active", searchOn);
  search.onclick = async () => {
    if (!tab) return;
    try { await callUnary("SetTabShowSearchBar", { paneId, tabId: tab.tabId, value: !searchOn }); }
    catch (e) { console.debug(e.message); }
  };

  // Windows-only "list all disks" button — navigates to the synthetic
  // file:// root, which the daemon's local provider expands into one
  // entry per logical drive (C:, D:, …). Linux and macOS don't need
  // this since "/" is a real directory.
  let disks = null;
  if (daemonOS() === "windows") {
    disks = iconBtn("icon-disks", "List all disks");
    disks.onclick = async () => {
      if (!tab) return;
      try {
        await callUnary("Navigate", {
          paneId, tabId: tab.tabId,
          cwd: { scheme: "file", path: "/" },
        });
        reloadPane(paneId);
      } catch (e) { showInfo(e.message); }
    };
  }

  const home  = iconBtn("icon-home",       "Home");
  home.onclick = async () => {
    if (!tab) return;
    try {
      const res = await callUnary("GetUserHome", {});
      if (!res.home) return;
      await callUnary("Navigate", { paneId, tabId: tab.tabId, cwd: res.home });
      reloadPane(paneId);
    } catch (e) { showInfo(e.message); }
  };
  const info  = iconBtn("icon-info",       "Properties");
  info.onclick = () => showProperties(paneId);
  const mkdir = iconBtn("icon-folder-new", "Create folder");
  mkdir.onclick = async () => { setActivePane(paneId); await mkdirPrompt(paneId); };
  const mkfile = iconBtn("icon-file-new",  "Create file");
  mkfile.onclick = async () => { await mkfilePrompt(paneId); };
  const del   = iconBtn("icon-trash",      "Delete");
  del.onclick = async () => { setActivePane(paneId); fileOp("delete"); };
  const symlink = iconBtn("icon-link",     "Symbolic Link");
  symlink.onclick = async () => {
    const items = targetsFor(paneId);
    if (items.length === 0) return;
    for (const e of items) {
      try { await callUnary("CreateSymlink", { target: e.path }); }
      catch (err) { showInfo(err.message); return; }
    }
    reloadPane(paneId);
  };
  const dup   = iconBtn("icon-clone",  "Clone");
  dup.onclick = () => doDuplicate(paneId);
  const cut   = iconBtn("icon-cut",        "Cut");
  cut.onclick = () => doClipboard(paneId, "MODE_CUT");
  const copy  = iconBtn("icon-copy",       "Copy");
  copy.onclick = () => doClipboard(paneId, "MODE_COPY");
  const paste = iconBtn("icon-paste",      "Paste");
  if (!pasteable) paste.disabled = true;
  paste.onclick = () => doPaste(paneId);

  // Disable every write-flavored toolbar button when the cwd is on a
  // read-only filesystem (archive/vm/disk plugins). Copy stays enabled
  // because copying *out* of a read-only FS is fine — the destination
  // handles its own write permission.
  if (readOnly) {
    for (const b of [mkdir, mkfile, del, symlink, dup, cut, paste]) {
      b.disabled = true;
      b.title = b.title + " (read-only filesystem)";
    }
  }

  const sep = () => { const s = document.createElement("span"); s.className = "sep"; return s; };
  const spacer = () => { const s = document.createElement("span"); s.className = "spacer"; return s; };

  const term = iconBtn("icon-terminal", "Open in Terminal");
  term.onclick = async () => {
    if (!tab) return;
    try { await callUnary("LaunchTerminal", { cwd: tab.cwd }); }
    catch (e) { showInfo(e.message); }
  };

  // disks is non-null only on Windows; we splice it in front of home so
  // the toolbar reads "[disks] [home] [info] …" — matching how Total
  // Commander / Explorer surfaces "This PC" before the user's profile.
  const leftCluster = disks ? [disks, home, info] : [home, info];
  bar.replaceChildren(
    ...leftCluster,
    sep(), mkdir, mkfile,
    sep(), del, dup, symlink,
    sep(), cut, copy, paste,
    spacer(),
    filter, hidden, search, term,
  );
}

function syncFilterRow(paneId) {
  const tab = activeTab(paneId);
  const fRow = document.getElementById(`filter-row-${paneId}`);
  const fInput = document.getElementById(`filter-${paneId}`);
  if (fRow) fRow.hidden = !(tab && tab.showFilterBar);
  if (fInput) {
    const desired = (tab && tab.filterText) || "";
    if (fInput.value !== desired) fInput.value = desired;
  }
  const sRow = document.getElementById(`search-row-${paneId}`);
  const sInput = document.getElementById(`search-${paneId}`);
  const sCase  = document.getElementById(`search-case-${paneId}`);
  if (sRow)   sRow.hidden = !(tab && tab.showSearchBar);
  if (sInput) {
    // Committed query is authoritative, but we mustn't overwrite a query
    // the user is actively typing (Enter hasn't been pressed yet).
    const desired = (tab && tab.searchQuery) || "";
    if (sInput.value !== desired && document.activeElement !== sInput) {
      sInput.value = desired;
    }
  }
  if (sCase) sCase.classList.toggle("active", !!(tab && tab.searchCaseSensitive));
}

// --- toolbar action helpers ----------------------------------------------
async function mkdirPrompt(paneId) {
  const tab = activeTab(paneId);
  if (!tab) return;
  const name = await promptName("New folder name");
  if (!name) return;
  try {
    await callUnary("Mkdir", { parent: tab.cwd, name });
    await reloadPane(paneId);
    setCursor(paneId, name);
  } catch (e) { showInfo(e.message); }
}

async function mkfilePrompt(paneId) {
  const tab = activeTab(paneId);
  if (!tab) return;
  const name = await promptName("New file name");
  if (!name) return;
  try {
    await callUnary("CreateFile", { parent: tab.cwd, name });
    await reloadPane(paneId);
    setCursor(paneId, name);
  } catch (e) { showInfo(e.message); }
}

function targetsFor(paneId) {
  const { list: selKeys } = currentSelection(paneId);
  const byKey = new Map(entries[paneId].filter(e => !e.__parent).map(e => [entryKey(e), e]));
  if (selKeys.length > 0) {
    return selKeys.map(k => byKey.get(k)).filter(Boolean);
  }
  const cur = entries[paneId][cursorIndex(paneId)];
  if (!cur || cur.__parent) return [];
  return [cur];
}

async function doDuplicate(paneId) {
  const items = targetsFor(paneId);
  if (!items.length) return;
  for (const e of items) {
    try { await callUnary("DuplicateEntry", { path: e.path }); }
    catch (err) { showInfo(err.message); }
  }
}

async function doClipboard(paneId, mode) {
  const items = targetsFor(paneId);
  if (!items.length) return;
  try {
    await callUnary("SetClipboard", {
      clipboard: { mode, paths: items.map(e => e.path) },
    });
  } catch (e) { showInfo(e.message); }
}

async function doPaste(paneId) {
  const tab = activeTab(paneId);
  if (!tab) return;
  const cb = state.clipboard || {};
  const verb = cb.mode === "MODE_CUT" ? "move" : "copy";
  const cbPaths = cb.paths || [];
  if (cbPaths.length === 0) return;
  const label = cbPaths.length === 1
    ? `"${(cbPaths[0].path || "").split("/").pop() || cbPaths[0].path || ""}"`
    : `${cbPaths.length} items`;
  // Reuse the op-confirm prompt so paste gets the same exclude UI as
  // F5/F6. The user can still hit Enter to accept defaults (no
  // filter), no extra clicks needed.
  const { action, excludes } = await promptOpConfirm(verb, label, (tab.cwd && tab.cwd.path) || "");
  if (!action) return;
  try {
    const res = await callUnary("PasteClipboard", { destPaneId: paneId, destTabId: tab.tabId, excludes });
    const opId = res && res.op && res.op.opId;
    if (opId) {
      const kindName = cb.mode === "MODE_CUT" ? "OP_KIND_MOVE" : "OP_KIND_COPY";
      openOpProgressDialog(opId, kindName);
    }
  } catch (e) { showInfo(e.message); }
}

// --- in-app info / confirm dialogs ---------------------------------------
const infoDialog = document.getElementById("info-dialog");
const infoBody   = document.getElementById("info-body");
document.getElementById("info-close").onclick = () => infoDialog.close();

// Every dialog wired with the shared .dlg-header chrome gets a close-X
// in its header. Rather than binding a click listener per dialog, a
// single delegated handler finds the enclosing <dialog> and dismisses
// it — same effect as pressing Esc.
document.addEventListener("click", (ev) => {
  const x = ev.target.closest(".dlg-x");
  if (!x) return;
  const dlg = x.closest("dialog");
  if (dlg) dlg.close();
});

function showInfo(message) {
  infoBody.textContent = message;
  infoDialog.showModal();
}

// promptDropOp asks the user how to handle a drop onto a pane list. Resolves
// to one of "copy", "move", "queue-copy", "queue-move", or null (cancel).
// queue-* variants call EnqueueCopy / EnqueueMove so the op sits in the
// shared ops queue (viewable via F9) until the user starts it.
const dropOpDialog     = document.getElementById("drop-op-dialog");
const dropOpBody       = document.getElementById("drop-op-body");
const dropOpCopy       = document.getElementById("drop-op-copy");
const dropOpMove       = document.getElementById("drop-op-move");
const dropOpQueueCopy  = document.getElementById("drop-op-queue-copy");
const dropOpQueueMove  = document.getElementById("drop-op-queue-move");
const dropOpCancel     = document.getElementById("drop-op-cancel");
function promptDropOp(message) {
  return new Promise((resolve) => {
    dropOpBody.textContent = message;
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      dropOpCopy.removeEventListener("click", onCopy);
      dropOpMove.removeEventListener("click", onMove);
      dropOpQueueCopy.removeEventListener("click", onQC);
      dropOpQueueMove.removeEventListener("click", onQM);
      dropOpCancel.removeEventListener("click", onCancel);
      dropOpDialog.removeEventListener("cancel", onCancel);
      dropOpDialog.close();
      resolve(v);
    };
    const onCopy   = () => finish("copy");
    const onMove   = () => finish("move");
    const onQC     = () => finish("queue-copy");
    const onQM     = () => finish("queue-move");
    const onCancel = (ev) => { if (ev) ev.preventDefault(); finish(null); };
    dropOpCopy.addEventListener("click", onCopy);
    dropOpMove.addEventListener("click", onMove);
    dropOpQueueCopy.addEventListener("click", onQC);
    dropOpQueueMove.addEventListener("click", onQM);
    dropOpCancel.addEventListener("click", onCancel);
    dropOpDialog.addEventListener("cancel", onCancel);
    dropOpDialog.showModal();
    setTimeout(() => dropOpCopy.focus(), 0);
  });
}

// promptOpConfirm is the F5/F6 copy/move prompt. Three outcomes: "do"
// (primary button — StartCopy/StartMove), "queue" (EnqueueCopy/
// EnqueueMove), or null (cancel). Verb ("copy"/"move") drives both the
// title text and the primary button label.
const opConfirmDialog    = document.getElementById("op-confirm-dialog");
const opConfirmBody      = document.getElementById("op-confirm-body");
const opConfirmDo        = document.getElementById("op-confirm-do");
const opConfirmQueue     = document.getElementById("op-confirm-queue");
const opConfirmCancel    = document.getElementById("op-confirm-cancel");
// Standard file-type groups surfaced as checkboxes in every Exclude
// filter. The keys map onto Settings/file-type group lists
// (settings/ft-video, settings/ft-audio, …) so they expand to the
// user's configured globs at collect-time via fileTypeGlobs(group).
const STANDARD_EXCLUDE_GROUPS = [
  ["video",          "Video"],
  ["audio",          "Audio"],
  ["pictures",       "Pictures"],
  ["documents",      "Documents"],
  ["disk_images",    "Disk images"],
  ["archives",       "Archives"],
  ["coding",         "Coding"],
  ["coding_folders", "Coding folders"],
];

// createExcludeFilter renders the shared Exclude filter UI inside
// `container` (a placeholder element). Reusable across every dialog
// that needs basename-glob excludes — op confirm, sync job, future
// download-url, etc. Returns a small API:
//   reset(existing)  → clears the standard checkboxes, rebuilds the
//                      custom-group row from Settings, and pre-fills
//                      the Custom text input with `existing` patterns.
//   collect()        → returns the final flat glob list (standard
//                      groups expanded via fileTypeGlobs + custom).
//   setHidden(b)     → toggles the whole component's visibility (used
//                      by the op-confirm dialog to suppress the filter
//                      block when the verb is "delete").
function createExcludeFilter(container) {
  if (!container) return { reset() {}, collect() { return []; }, setHidden() {} };
  const fs = document.createElement("fieldset");
  fs.style.cssText = "margin:12px 0 0 0;padding:6px 10px 8px 10px;border:1px solid var(--border-subtle);border-radius:4px;font-size:11px;color:var(--fg-dim)";
  const legend = document.createElement("legend");
  legend.textContent = "Exclude";
  legend.style.cssText = "padding:0 6px;font-size:11px;color:var(--fg-dim)";
  fs.appendChild(legend);
  const groupsRow = document.createElement("div");
  groupsRow.style.cssText = "display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center";
  const stdBoxes = [];
  for (const [group, label] of STANDARD_EXCLUDE_GROUPS) {
    const lab = document.createElement("label");
    lab.style.cssText = "display:inline-flex;align-items:center;gap:4px;cursor:pointer";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.style.cssText = "margin:0;width:13px;height:13px";
    lab.append(cb, document.createTextNode(label));
    groupsRow.appendChild(lab);
    stdBoxes.push({ group, el: cb });
  }
  const customSlot = document.createElement("span");
  customSlot.style.cssText = "display:contents";
  groupsRow.appendChild(customSlot);
  fs.appendChild(groupsRow);
  const customRow = document.createElement("div");
  customRow.style.cssText = "display:flex;align-items:center;gap:6px;margin-top:8px";
  const customLab = document.createElement("label");
  customLab.style.cssText = "white-space:nowrap";
  customLab.textContent = "Custom:";
  const customInput = document.createElement("input");
  customInput.type = "text";
  customInput.placeholder = "*.iso, *.tmp, build";
  customInput.style.cssText = "flex:1 1 0;min-width:0;width:auto;background:var(--input-bg);color:var(--fg);border:1px solid var(--border-subtle);border-radius:3px;padding:3px 6px;font:inherit;font-size:11px;outline:none";
  customRow.append(customLab, customInput);
  fs.appendChild(customRow);
  container.replaceChildren(fs);

  function renderCustomBoxes() {
    customSlot.replaceChildren();
    for (const name of customGroupNames()) {
      const lab = document.createElement("label");
      lab.style.cssText = "display:inline-flex;align-items:center;gap:4px;cursor:pointer";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.style.cssText = "margin:0;width:13px;height:13px";
      cb.dataset.customGroup = name;
      lab.append(cb, document.createTextNode(customGroupLabel(name)));
      customSlot.appendChild(lab);
    }
  }

  return {
    reset(existing) {
      for (const { el } of stdBoxes) el.checked = false;
      renderCustomBoxes();
      customInput.value = (existing && existing.length) ? existing.join(", ") : "";
    },
    collect() {
      const out = [];
      for (const { group, el } of stdBoxes) {
        if (el.checked) out.push(...fileTypeGlobs(group));
      }
      for (const cb of customSlot.querySelectorAll("input[type=checkbox]")) {
        if (cb.checked) out.push(...fileTypeGlobs(cb.dataset.customGroup));
      }
      for (const p of customInput.value.split(",").map(s => s.trim()).filter(Boolean)) {
        out.push(p);
      }
      return out;
    },
    setHidden(hidden) { fs.hidden = !!hidden; },
  };
}

// Instantiated below for the op-confirm dialog; sync-pairing dialog
// instantiates its own near the rest of its setup.
const opConfirmFilter = createExcludeFilter(document.getElementById("op-confirm-filter"));

// promptOpConfirm resolves to { action, excludes } where action is
// "do" / "queue" / null (cancel). Callers pass excludes through to
// StartCopy/Move/EnqueueCopy/Move so the daemon's recursive walker
// skips the matching entries.
function promptOpConfirm(verb, label, destPath) {
  return new Promise((resolve) => {
    const verbCap = verb.charAt(0).toUpperCase() + verb.slice(1);
    opConfirmBody.textContent = destPath
      ? `${verbCap} ${label} to ${destPath}?`
      : `${verbCap} ${label}?`;
    opConfirmDo.textContent    = verbCap;          // "Copy" / "Move"
    opConfirmQueue.textContent = verbCap + " Q";   // "Copy Q" / "Move Q"
    // Reset filter UI per open — checkboxes off, custom text empty,
    // custom-group checkboxes rebuilt fresh so newly-added Settings
    // groups appear without a page reload.
    opConfirmFilter.reset([]);
    // Delete doesn't honor excludes daemon-side; hide the whole
    // filter block so the dialog doesn't promise something it can't do.
    opConfirmFilter.setHidden(verb === "delete");
    let settled = false;
    const finish = (action) => {
      if (settled) return;
      settled = true;
      opConfirmDo.removeEventListener("click", onDo);
      opConfirmQueue.removeEventListener("click", onQueue);
      opConfirmCancel.removeEventListener("click", onCancel);
      opConfirmDialog.removeEventListener("cancel", onCancel);
      opConfirmDialog.close();
      const excludes = action ? opConfirmFilter.collect() : [];
      resolve({ action, excludes });
    };
    const onDo     = () => finish("do");
    const onQueue  = () => finish("queue");
    const onCancel = (ev) => { if (ev) ev.preventDefault(); finish(null); };
    opConfirmDo.addEventListener("click", onDo);
    opConfirmQueue.addEventListener("click", onQueue);
    opConfirmCancel.addEventListener("click", onCancel);
    opConfirmDialog.addEventListener("cancel", onCancel);
    opConfirmDialog.showModal();
    setTimeout(() => opConfirmDo.focus(), 0);
  });
}

// --- foreground op progress dialog ----------------------------------------
// Shown while a non-queued copy/move/delete runs. Tracks the op via
// state.ops, refreshes the file label / progress bar on every state
// mutation that flows through the renderer's main render() pipeline.
// Cancel sends a CANCEL ControlOp; Background closes the dialog while
// the op continues. Auto-closes when the op reaches a terminal phase.
const opProgressDialog     = document.getElementById("op-progress-dialog");
const opProgressTitle      = document.getElementById("op-progress-title");
const opProgressFile       = document.getElementById("op-progress-file");
const opProgressBar        = document.getElementById("op-progress-bar");
const opProgressPct        = document.getElementById("op-progress-pct");
const opProgressCurBar     = document.getElementById("op-progress-cur-bar");
const opProgressCurPct     = document.getElementById("op-progress-cur-pct");
const opProgressMeta       = document.getElementById("op-progress-meta");
const opProgressMessages   = document.getElementById("op-progress-messages");
const opProgressCancel     = document.getElementById("op-progress-cancel");
const opProgressBackground = document.getElementById("op-progress-background");

// Currently-tracked opId, or null when the dialog is closed. The render
// pipeline checks this and updates the dialog DOM in-place.
let activeProgressOpId = null;

function openOpProgressDialog(opId, kind) {
  if (!opId) return;
  activeProgressOpId = opId;
  const verb = ({
    OP_KIND_COPY: "Copying",
    OP_KIND_MOVE: "Moving",
    OP_KIND_DELETE: "Deleting",
  })[kind] || "Working";
  opProgressTitle.textContent = verb + "…";
  opProgressFile.textContent  = " ";
  opProgressBar.style.width   = "0%";
  opProgressPct.textContent   = "0%";
  opProgressCurBar.style.width = "0%";
  opProgressCurPct.textContent = "0%";
  if (opProgressMessages) opProgressMessages.textContent = "";
  opProgressMeta.textContent  = " ";
  if (!opProgressDialog.open) opProgressDialog.showModal();
}

function closeOpProgressDialog() {
  activeProgressOpId = null;
  if (opProgressDialog.open) opProgressDialog.close();
}

// updateOpProgressDialog repaints the dialog from the latest state.ops
// snapshot. Called from render() so it stays in sync with the state-
// stream cadence (no extra polling). Auto-closes on terminal phase.
function updateOpProgressDialog() {
  if (!activeProgressOpId) return;
  const op = state.ops && state.ops[activeProgressOpId];
  if (!op) return;
  if (op.phase === "OP_PHASE_DONE" ||
      op.phase === "OP_PHASE_FAILED" ||
      op.phase === "OP_PHASE_CANCELLED") {
    closeOpProgressDialog();
    return;
  }
  const p = op.progress || {};
  const cur = p.currentSrc || {};
  opProgressFile.textContent = cur.path ? cur.path : " ";
  const done  = parseInt(p.bytesDone  || "0", 10);
  const total = parseInt(p.bytesTotal || "0", 10);
  const pct   = total > 0 ? Math.min(100, Math.round(100 * done / total)) : 0;
  opProgressBar.style.width = pct + "%";
  opProgressPct.textContent = pct + "%";
  // Current-file bar (sits between the filename and the total bar).
  const curDone  = parseInt(p.currentBytesDone  || "0", 10);
  const curTotal = parseInt(p.currentBytesTotal || "0", 10);
  const curPct   = curTotal > 0 ? Math.min(100, Math.round(100 * curDone / curTotal)) : 0;
  opProgressCurBar.style.width = curPct + "%";
  opProgressCurPct.textContent = curPct + "%";
  const filesDone  = p.filesDone  || 0;
  const filesTotal = p.filesTotal || 0;
  const rate = parseFloat(p.rateBps || "0");
  const paused = op.phase === "OP_PHASE_PAUSED";
  const meta = `${humanSize(done)} / ${humanSize(total)} · ${filesDone} / ${filesTotal} files` +
    (paused ? " · paused" : (rate > 0 ? ` · ${humanSize(rate)}/s` : ""));
  opProgressMeta.textContent = meta;
  // Resume-time decisions / soft errors (source changed, plugin
  // doesn't support range, etc.) flow in OpState.messages. Render
  // each on its own line under the meta. Newest at the bottom so the
  // scroll stays anchored to the latest message.
  if (opProgressMessages) {
    const msgs = op.messages || [];
    opProgressMessages.textContent = msgs.join("\n");
    opProgressMessages.scrollTop = opProgressMessages.scrollHeight;
  }
}

opProgressCancel.addEventListener("click", async () => {
  const id = activeProgressOpId;
  if (!id) { closeOpProgressDialog(); return; }
  try { await callUnary("ControlOp", { opId: id, action: "OP_CONTROL_CANCEL" }); }
  catch (err) { console.debug("ControlOp CANCEL:", err.message); }
  // Don't close the dialog here — let the state-stream OP_PHASE_CANCELLED
  // update close it via updateOpProgressDialog. That way the user sees
  // confirmation that cancel landed before the dialog goes away.
});
opProgressBackground.addEventListener("click", () => {
  closeOpProgressDialog();
});
// Prevent Esc from cancelling the op silently — Esc closes the dialog
// in "Background" mode (op continues), matching the explicit button.
opProgressDialog.addEventListener("cancel", (ev) => {
  ev.preventDefault();
  closeOpProgressDialog();
});

const confirmDialog = document.getElementById("confirm-dialog");
const confirmBody   = document.getElementById("confirm-body");
const confirmOk     = document.getElementById("confirm-ok");
const confirmCancel = document.getElementById("confirm-cancel");

function showConfirm(message) {
  return new Promise((resolve) => {
    confirmBody.textContent = message;
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      confirmOk.removeEventListener("click", onOk);
      confirmCancel.removeEventListener("click", onCancel);
      confirmDialog.removeEventListener("cancel", onCancel);
      confirmDialog.close();
      resolve(v);
    };
    const onOk     = () => finish(true);
    const onCancel = (ev) => { if (ev) ev.preventDefault(); finish(false); };
    confirmOk.addEventListener("click", onOk);
    confirmCancel.addEventListener("click", onCancel);
    confirmDialog.addEventListener("cancel", onCancel);
    confirmDialog.showModal();
    setTimeout(() => confirmOk.focus(), 0);
  });
}

// --- in-app name prompt dialog -------------------------------------------
const inputDialog  = document.getElementById("input-dialog");
const inputForm    = document.getElementById("input-form");
const inputTitle   = document.getElementById("input-title");
const inputField   = document.getElementById("input-field");
const inputMessage = document.getElementById("input-message");
const inputCancel  = document.getElementById("input-cancel");

// promptName opens a modal text input. Resolves to the trimmed value or null.
//
// opts: { message?: string, secret?: boolean, raw?: boolean }
//   message — sub-line shown above the input, useful as context.
//   secret  — masks input (type=password) and disables auto-trim so leading/
//             trailing whitespace in passwords is preserved.
//   raw     — return the field value as-is without trimming or null-on-empty.
function promptName(title, initial = "", opts = {}) {
  return new Promise((resolve) => {
    const secret = !!opts.secret;
    const raw    = !!opts.raw || secret;
    inputTitle.textContent = title;
    if (opts.message) {
      inputMessage.textContent = opts.message;
      inputMessage.hidden = false;
    } else {
      inputMessage.textContent = "";
      inputMessage.hidden = true;
    }
    inputField.type = secret ? "password" : "text";
    inputField.value = initial;
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      inputForm.removeEventListener("submit", onSubmit);
      inputCancel.removeEventListener("click", onCancel);
      inputDialog.removeEventListener("cancel", onCancel);
      // Restore default input shape so re-entrant callers don't inherit.
      inputField.type = "text";
      inputMessage.hidden = true;
      inputDialog.close();
      resolve(v);
    };
    const onSubmit = (ev) => {
      ev.preventDefault();
      const v = raw ? inputField.value : inputField.value.trim();
      finish(raw ? v : (v || null));
    };
    const onCancel = (ev) => {
      if (ev) ev.preventDefault();
      finish(null);
    };
    inputForm.addEventListener("submit", onSubmit);
    inputCancel.addEventListener("click", onCancel);
    inputDialog.addEventListener("cancel", onCancel);
    inputDialog.showModal();
    setTimeout(() => { inputField.focus(); inputField.select(); }, 0);
  });
}

const propsDialog = document.getElementById("props-dialog");
const propsBody   = document.getElementById("props-body");

// formatPermissions renders an octal mode + rwx-style POSIX string
// (e.g. "0755 (rwxr-xr-x)"). Setuid / setgid / sticky bits show as
// "s" / "S" / "t" / "T" in their standard slots, matching ls -l.
function formatPermissions(mode) {
  // Go's fs.FileMode bits include high bits for ModeDir / ModeSymlink
  // etc. — we only want the permission low 12 bits (setuid + setgid +
  // sticky + the three rwx triads).
  const perm = mode & 0o7777;
  const octal = "0" + perm.toString(8).padStart(4, "0").slice(-4);
  const triads = [
    [(perm >> 6) & 7, perm & 0o4000, "s", "S"],
    [(perm >> 3) & 7, perm & 0o2000, "s", "S"],
    [(perm >> 0) & 7, perm & 0o1000, "t", "T"],
  ];
  let rwx = "";
  for (const [bits, special, onChar, offChar] of triads) {
    rwx += (bits & 4) ? "r" : "-";
    rwx += (bits & 2) ? "w" : "-";
    if (special) {
      rwx += (bits & 1) ? onChar : offChar;
    } else {
      rwx += (bits & 1) ? "x" : "-";
    }
  }
  return `${octal} (${rwx})`;
}

function renderPropsBody(items, sizeMap) {
  return items.map(e => {
    // Symlinks: type reads "Symlink → <Directory|File>" so the row in
    // the dialog mirrors what the file-list shows ("name (→ target)").
    let type;
    if (e.isSymlink) type = e.isDir ? "Symlink: Directory" : "Symlink: File";
    else             type = e.isDir ? "Directory" : "File";
    const bytes = parseInt((e.size || 0).toString(), 10);
    const human = e.isDir
      ? (sizeMap.get(e.path?.path) || "computing…")
      : formatSize(e);
    const sizeLine = e.isDir
      ? human
      : (Number.isFinite(bytes) && bytes >= 0 ? `${human} (${bytes} bytes)` : human);
    const created = formatCtime(e);
    // POSIX: show octal + rwx-style permissions. Windows: show the
    // RHSA attribute string the daemon filled in instead (Mode bits
    // aren't meaningful on Windows). Fall through to a plain octal
    // display when neither was populated.
    const permsLine = e.attributes
      ? `Attrs:       ${e.attributes}`
      : `Permissions: ${formatPermissions(e.mode || 0)}`;
    const targetLine = e.isSymlink
      ? `Target:      ${e.symlinkTarget || "(unresolved)"}\n`
      : "";
    return `Name:        ${e.name}
Path:        ${e.path?.path || ""}
Type:        ${type}
${targetLine}Size:        ${sizeLine}
Owner:       ${e.owner || "—"}
Group:       ${e.group || "—"}
Created:     ${created || "—"}
Modified:    ${formatMtime(e)}
${permsLine}`;
  }).join("\n\n——\n\n");
}

function showProperties(paneId) {
  let items = targetsFor(paneId);
  if (items.length === 0) {
    const tab = activeTab(paneId);
    if (!tab) return;
    items = [{ name: tab.cwd.path.split("/").filter(Boolean).pop() || "/", path: tab.cwd, isDir: true }];
  }
  const sizeMap = new Map();
  const update = () => { propsBody.textContent = renderPropsBody(items, sizeMap); };
  update();
  propsDialog.showModal();
  // Backfill the fields ListDir intentionally skipped (mode, createTime,
  // symlinkTarget) by issuing a Stat per item. ListDir trims those to keep
  // big-directory listings cheap; the Properties dialog is the rare path
  // that needs them, so we round-trip on demand.
  for (const e of items) {
    if (!e.path || !e.path.path) continue;
    (async () => {
      try {
        const res = await callUnary("Stat", { path: e.path });
        const full = res.entry || {};
        if (full.mode !== undefined)       e.mode       = full.mode;
        if (full.createTime !== undefined) e.createTime = full.createTime;
        if (full.symlinkTarget)            e.symlinkTarget = full.symlinkTarget;
        if (full.owner)                    e.owner         = full.owner;
        if (full.group)                    e.group         = full.group;
        if (full.attributes)               e.attributes    = full.attributes;
        if (propsDialog.open) update();
      } catch (err) { console.debug("Stat:", err.message); }
    })();
  }
  // Fire ComputeSize for every directory entry and update when each returns.
  for (const e of items) {
    if (!e.isDir) continue;
    (async () => {
      try {
        const res = await callUnary("ComputeSize", { path: e.path });
        const b = parseInt(res.bytes || "0", 10);
        const f = parseInt(res.files || "0", 10);
        const d = parseInt(res.dirs  || "0", 10);
        sizeMap.set(e.path?.path, `${humanSize(b)}  (${f} file(s), ${d} dir(s))`);
      } catch (err) {
        sizeMap.set(e.path?.path, `(error: ${err.message})`);
      }
      if (propsDialog.open) update();
    })();
  }
}

for (const paneId of ["left", "right"]) {
  const fInput = document.getElementById(`filter-${paneId}`);
  fInput.oninput = async () => {
    const tab = activeTab(paneId);
    if (!tab) return;
    try { await callUnary("SetTabFilter", { paneId, tabId: tab.tabId, filterText: fInput.value }); }
    catch (e) { console.debug("SetTabFilter:", e.message); }
  };
  const fClear = document.getElementById(`filter-clear-${paneId}`);
  if (fClear) fClear.onclick = async () => {
    const tab = activeTab(paneId);
    if (!tab) return;
    try { await callUnary("SetTabFilter", { paneId, tabId: tab.tabId, filterText: "" }); }
    catch (e) { console.debug("SetTabFilter:", e.message); }
    fInput.focus();
  };
  // Search input only applies on Enter or when the Go button is clicked —
  // typing doesn't thrash the daemon with a recursive walk per keystroke.
  const sInput = document.getElementById(`search-${paneId}`);
  const applySearch = async () => {
    const tab = activeTab(paneId);
    if (!tab) return;
    // Mark this pane's search as user-initiated so subsequent state
    // mutations (e.g. case-sensitive toggle, query change) re-fire the
    // walk. The flag is per-renderer-session so a fresh page load with
    // a persisted query no longer auto-searches.
    searchInitiated[paneId] = true;
    try { await callUnary("SetTabSearch", { paneId, tabId: tab.tabId, searchQuery: sInput.value }); }
    catch (e) { console.debug("SetTabSearch:", e.message); }
  };
  sInput.onkeydown = (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); applySearch(); }
    else if (ev.key === "Escape") { ev.preventDefault(); sInput.blur(); }
  };
  const sGo = document.getElementById(`search-go-${paneId}`);
  if (sGo) sGo.onclick = applySearch;
  const sCase = document.getElementById(`search-case-${paneId}`);
  if (sCase) sCase.onclick = async () => {
    const tab = activeTab(paneId);
    if (!tab) return;
    const next = !tab.searchCaseSensitive;
    try { await callUnary("SetTabSearchCaseSensitive", { paneId, tabId: tab.tabId, caseSensitive: next }); }
    catch (e) { console.debug("SetTabSearchCaseSensitive:", e.message); }
  };
}

let renderScheduled = false;
function scheduleRender() {
  if (renderScheduled) return;
  renderScheduled = true;
  queueMicrotask(() => { renderScheduled = false; render(); });
}

// Incremental DOM updaters for cursor / selection / active-pane
// changes — flip classes on the affected rows instead of calling
// render() (which replaceChildren()'s the whole list). On a folder
// with ~2k entries the full rebuild was burning ~7k DOM creations
// per cursor move; these helpers are O(1) or O(N) classList flips.

function renderCursorOnly(paneId) {
  const listEl = document.getElementById(`list-${paneId}`);
  if (!listEl) return;
  const tab = activeTab(paneId);
  const cursorName = (tab && tab.cursorName) || "";
  // Virtual-list aware: when the cursor row may be outside the
  // currently-rendered window we compute its expected y-position from
  // its index × rowH and bring it into view by adjusting scrollTop.
  // Native scrollIntoView only works on existing DOM nodes, so it'd
  // silently no-op for off-screen rows. paintList then rebuilds the
  // visible window with the cursor class applied.
  if (cursorName) {
    const idx = entries[paneId].findIndex(e => entryKey(e) === cursorName);
    if (idx >= 0) {
      const rowH = virtualState[paneId].rowH || 22;
      const top = idx * rowH;
      const bottom = top + rowH;
      if (top < listEl.scrollTop) {
        listEl.scrollTop = top;
      } else if (bottom > listEl.scrollTop + listEl.clientHeight) {
        listEl.scrollTop = bottom - listEl.clientHeight;
      }
    }
  }
  paintList(paneId);
  // If the OTHER pane has a quick-viewer open and we just moved the
  // cursor here, refresh the viewer with the new file.
  if (typeof maybeRefreshQuickViewer === "function") maybeRefreshQuickViewer(paneId);
}

function renderSelectionOnly(paneId) {
  // With virtualization, only visible rows are in the DOM. paintList
  // applies multi-selected classes from the latest tab.selectedNames
  // during build, so a single paintList is the correct update path.
  paintList(paneId);
}

// updateTabsOverflowBtn hides the ▤ "all tabs" button on a pane when
// every tab fits in the strip (no horizontal overflow). Compares
// scrollWidth vs clientWidth — a 1px slack absorbs sub-pixel rounding
// from xforms / fractional layout.
function updateTabsOverflowBtn(paneId) {
  const strip = document.getElementById(`tabs-${paneId}`);
  const btn   = document.getElementById(`tabs-overflow-${paneId}`);
  if (!strip || !btn) return;
  btn.hidden = strip.scrollWidth - strip.clientWidth <= 1;
}

// Re-check overflow visibility on pane resize too — chrome below the
// tab-row can grow / shrink (filter / search inputs toggle), and the
// pane itself resizes when the user drags between panes.
for (const paneId of ["left", "right"]) {
  const strip = document.getElementById(`tabs-${paneId}`);
  if (!strip || !window.ResizeObserver) continue;
  new ResizeObserver(() => updateTabsOverflowBtn(paneId)).observe(strip);
}

function renderActivePaneOnly() {
  for (const paneId of ["left", "right"]) {
    const pane = document.querySelector(`.pane[data-pane="${paneId}"]`);
    if (pane) pane.classList.toggle("active", activePane === paneId);
  }
}

// SVG icon templates for the per-row file-list cells. cloneNode(true) is
// dramatically faster than re-parsing innerHTML on every row — for huge
// directories like C:\Windows\System32 (~3k entries) this drops several
// hundred ms off render() because we skip the HTML parser entirely.
const SVG_NS = "http://www.w3.org/2000/svg";
function makeRowIconTemplate(iconId) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "glyph");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", "#" + iconId);
  svg.appendChild(use);
  return svg;
}
const ROW_ICON_FOLDER = makeRowIconTemplate("icon-folder");
const ROW_ICON_FILE   = makeRowIconTemplate("icon-file");
const ROW_ICON_LINK   = makeRowIconTemplate("icon-link");
const ROW_ICON_TARGET = makeRowIconTemplate("icon-target");

// --- file-list virtualization --------------------------------------------
// paintList renders only the rows currently visible inside the scrolling
// list container; off-screen rows live as a top + bottom spacer pair so
// the scrollbar reflects the full directory height. /usr/lib (~5k rows)
// used to build 30k+ DOM nodes per render — now it's ~50 rows × ~5
// nodes, dropping a full paint from hundreds of ms to a few.
//
// Per-pane state: rowH is the measured row height (re-measured on every
// paint so a CSS tweak doesn't break math); scrollWired is one-shot
// guard that wires the scroll listener exactly once per listEl.
const virtualState = {
  left:  { rowH: 22, scrollWired: false, scrollRAF: 0, lastEntriesRef: null },
  right: { rowH: 22, scrollWired: false, scrollRAF: 0, lastEntriesRef: null },
};

function buildRow(paneId, e, i, cursorIdx, selSet) {
  const row = document.createElement("div");
  const isCursor = i === cursorIdx;
  const isSelected = selSet.has(e.name);
  // Stripe parity is taken from the data index (not nth-child) so the
  // same entry keeps the same shade across scrolls — virtualization
  // hides off-screen rows so DOM position would otherwise shimmer.
  const isAlt = (i % 2) === 1;
  row.className = "row" + (e.isDir ? " dir" : "") + (isCursor ? " cursor" : "") + (isSelected ? " multi-selected" : "") + (isAlt ? " alt" : "");
  // data-name keeps renderCursorOnly/renderSelectionOnly's querySelector
  // path working for the rows that *are* in the DOM. Off-screen rows
  // get repainted from scratch when scrolled into view.
  row.dataset.name = e.name;
  row.style.gridTemplateColumns = gridTemplate(paneId);
  for (const c of COLUMNS) {
    const cell = document.createElement("div");
    cell.className = "cell " + c.id + " align-" + c.align;
    switch (c.id) {
      case "icon":  cell.appendChild((e.isDir ? ROW_ICON_FOLDER : ROW_ICON_FILE).cloneNode(true)); break;
      case "name":
        if (e.__searchRelPath) {
          cell.classList.add("search-relpath");
          cell.textContent = e.__searchRelPath;
          cell.title = e.__searchRelPath;
        } else if (e.isSymlink) {
          cell.textContent = e.name + "  ";
          if (e.symlinkTarget) {
            const tgtIcon = ROW_ICON_TARGET.cloneNode(true);
            tgtIcon.style.display = "inline-block";
            tgtIcon.style.width = "11px";
            tgtIcon.style.height = "11px";
            tgtIcon.style.verticalAlign = "-1px";
            cell.appendChild(tgtIcon);
            const tail = document.createElement("span");
            tail.textContent = e.symlinkTarget;
            tail.style.opacity = "0.6";
            tail.style.fontStyle = "italic";
            tail.style.fontSize = "11px";
            cell.appendChild(tail);
            cell.title = e.name + " → " + e.symlinkTarget;
          }
        } else {
          cell.textContent = e.name;
        }
        break;
      case "size":  cell.textContent = formatSize(e); break;
      case "mtime": cell.textContent = formatMtime(e); break;
    }
    row.appendChild(cell);
  }
  row.onclick = (ev) => {
    setActivePane(paneId);
    const key = entryKey(e);
    if (e.__parent) {
      setCursor(paneId, key);
      return;
    }
    if (ev.ctrlKey || ev.metaKey) {
      toggleSelection(paneId, key);
      shiftAnchor[paneId] = key;
    } else if (ev.shiftKey) {
      extendSelection(paneId, key);
    } else {
      setSelection(paneId, []);
      shiftAnchor[paneId] = key;
    }
    setCursor(paneId, key);
  };
  row.ondblclick = () => {
    setActivePane(paneId);
    setCursor(paneId, entryKey(e));
    descend(paneId, e);
  };
  row.oncontextmenu = (ev) => {
    if (e.__parent) return;
    ev.preventDefault();
    setActivePane(paneId);
    setCursor(paneId, entryKey(e));
    showRowMenu(paneId, e, ev.clientX, ev.clientY);
  };
  if (!e.__parent) {
    row.draggable = true;
    row.addEventListener("dragstart", (ev) => {
      const { set: selSet2 } = currentSelection(paneId);
      const paths = selSet2.has(e.name)
        ? entries[paneId].filter(x => !x.__parent && selSet2.has(x.name)).map(x => x.path)
        : [e.path];
      ev.dataTransfer.setData("application/x-commander-paths", JSON.stringify(paths));
      ev.dataTransfer.setData("application/x-commander-source", "list");
      ev.dataTransfer.effectAllowed = "copyMove";
    });
  }
  return row;
}

function paintList(paneId) {
  const listEl = document.getElementById(`list-${paneId}`);
  if (!listEl) return;
  // Wire scroll → rAF-coalesced repaint exactly once per pane.
  if (!virtualState[paneId].scrollWired) {
    listEl.addEventListener("scroll", () => {
      if (virtualState[paneId].scrollRAF) return;
      virtualState[paneId].scrollRAF = requestAnimationFrame(() => {
        virtualState[paneId].scrollRAF = 0;
        paintList(paneId);
      });
    }, { passive: true });
    virtualState[paneId].scrollWired = true;
  }
  const list = entries[paneId];
  // Recompute fixed columns only when the entries array reference
  // actually changes (reloadPane / restorePane / sort assigns a new
  // array). Plain scroll re-runs paintList with the same reference,
  // and we don't want to walk N entries on every wheel tick.
  if (virtualState[paneId].lastEntriesRef !== list) {
    virtualState[paneId].lastEntriesRef = list;
    recomputeFixedCols(paneId);
    // Re-render header too so the cell widths in the col-hdr match
    // the new track widths used by row build below.
    renderColumnHeader(paneId);
  }
  const total = list.length;
  if (total === 0) {
    listEl.replaceChildren();
    return;
  }
  const rowH = virtualState[paneId].rowH || 22;
  const viewportH = listEl.clientHeight || 600;
  const buffer = 10; // rows above + below the viewport so quick scrolls don't flash empty
  // Stale-scrollTop guard: when entries shrinks (cd from /lib to a
  // small dir, or filter narrows the list), scrollTop can sit past
  // the new content's end. Clamp before computing the window so we
  // don't render an empty band while the browser's own clamp catches
  // up next paint.
  const maxScroll = Math.max(0, total * rowH - viewportH);
  if (listEl.scrollTop > maxScroll) listEl.scrollTop = maxScroll;
  const scrollTop = listEl.scrollTop;
  let firstIdx = Math.floor(scrollTop / rowH) - buffer;
  let lastIdx  = Math.ceil((scrollTop + viewportH) / rowH) + buffer;
  if (firstIdx < 0) firstIdx = 0;
  if (lastIdx > total) lastIdx = total;
  if (firstIdx > lastIdx) firstIdx = lastIdx;
  const cursorIdx = cursorIndex(paneId);
  const { set: selSet } = currentSelection(paneId);
  const topPad    = firstIdx * rowH;
  const bottomPad = (total - lastIdx) * rowH;
  const topSpacer = document.createElement("div");
  topSpacer.className = "list-spacer";
  topSpacer.style.height = topPad + "px";
  const bottomSpacer = document.createElement("div");
  bottomSpacer.className = "list-spacer";
  bottomSpacer.style.height = bottomPad + "px";
  const frag = [topSpacer];
  for (let i = firstIdx; i < lastIdx; i++) {
    frag.push(buildRow(paneId, list[i], i, cursorIdx, selSet));
  }
  frag.push(bottomSpacer);
  listEl.replaceChildren(...frag);
  // Re-measure row height from a real row each paint — cheap, and lets
  // CSS changes (font size, padding) take effect without a code change.
  const firstRow = listEl.querySelector(".row");
  if (firstRow) {
    const h = firstRow.getBoundingClientRect().height;
    if (h > 0 && Math.abs(h - virtualState[paneId].rowH) > 0.5) {
      virtualState[paneId].rowH = h;
    }
  }
}

function render() {
  for (const paneId of ["left", "right"]) {
    const pane = document.querySelector(`.pane[data-pane="${paneId}"]`);
    pane.classList.toggle("active", activePane === paneId);

    const tab = activeTab(paneId);
    const isTerm = !!(tab && tab.kind === "TAB_KIND_TERMINAL");
    // Toggle terminal host vs. file-list view: when the active tab is
    // a terminal, the pane shows the xterm host and hides list/cols;
    // otherwise the usual file-list chrome.
    const termHost  = document.getElementById(`term-${paneId}`);
    const pathRow   = document.getElementById(`path-row-${paneId}`);
    const toolbar   = document.getElementById(`toolbar-${paneId}`);
    // term-host uses an `active` class (not the hidden attribute) so
    // display:none never touches it — xterm's renderer stays consistent
    // across tab switches. The overlay sits above the file chrome and
    // is only pointer-events: auto when active.
    if (termHost) termHost.classList.toggle("active", isTerm);
    // Terminal tabs: hide the path-row (nav buttons + cwd header) and
    // the pane-toolbar (file ops) — none of it applies to a shell.
    // Filter / search inputs also hide for the same reason. Chrome
    // returns when the active tab is a file tab again.
    if (pathRow) pathRow.hidden = isTerm;
    if (toolbar) toolbar.hidden = isTerm;
    if (isTerm) {
      const f = document.getElementById(`filter-${paneId}`);
      const s = document.getElementById(`search-row-${paneId}`);
      if (f) f.hidden = true;
      if (s) s.hidden = true;
    }
    // Activate / deactivate the xterm instance bound to this pane.
    syncTerminal(paneId, isTerm ? tab : null);
    // Header line: show cwd for file tabs, the terminal title otherwise.
    const hdr = document.getElementById(`hdr-${paneId}`);
    if (isTerm)        hdr.textContent = tab.title || "terminal";
    else if (tab)      hdr.textContent = formatCwdPath(tab.cwd) || "—";
    else               hdr.textContent = "—";
    hdr.scrollLeft = hdr.scrollWidth;

    const tabsEl = document.getElementById(`tabs-${paneId}`);
    const tabs = state.panes[paneId]?.tabs || [];
    let activeTabEl = null;
    tabsEl.replaceChildren(...tabs.map(t => {
      const d = document.createElement("div");
      const isActive = t.tabId === state.panes[paneId].activeTabId;
      d.className = "tab" +
        (isActive ? " active" : "") +
        (t.pinned ? " pinned" : "");
      if (isActive) activeTabEl = d;
      // Pinned indicator FIRST — leftmost element so a cluster of
      // pinned tabs reads as a visually coherent group. Shown only when
      // the tab is pinned; not interactive (toggling via context menu).
      // 📌 emoji keeps its system color for the familiar yellow pin.
      if (t.pinned) {
        const pinInd = document.createElement("span");
        pinInd.className = "pin-ind";
        pinInd.title = "Pinned";
        pinInd.textContent = "📌";
        d.appendChild(pinInd);
      }

      // Site/folder icon — terminal tabs use the terminal glyph;
      // otherwise sftp when the cwd is on an SFTP-mounted host,
      // folder for plain local paths.
      const tabIcon = document.createElement("span");
      tabIcon.className = "tab-icon";
      let iconId;
      if (t.kind === "TAB_KIND_TERMINAL")    iconId = "icon-terminal";
      else if (isSftpTabCwd(t.cwd))          iconId = "icon-sftp";
      else                                   iconId = "icon-folder";
      tabIcon.innerHTML = `<svg class="glyph"><use href="#${iconId}"/></svg>`;
      d.appendChild(tabIcon);

      const label = document.createElement("span");
      label.className = "label";
      label.textContent = t.title || formatCwdPath(t.cwd) || "(tab)";
      d.appendChild(label);
      // Activity dot: terminal tab with pending output that the user
      // hasn't seen yet (background tab in its pane).
      const entry = t.kind === "TAB_KIND_TERMINAL" ? terms[t.terminalSessionId] : null;
      const isActiveTab = t.tabId === state.panes[paneId].activeTabId;
      if (entry && entry.activity > 0 && !isActiveTab) {
        const dot = document.createElement("span");
        dot.className = "tab-unread";
        dot.title = "Output available";
        d.appendChild(dot);
      }
      // Clicking a tab always takes its pane as the active pane.
      // Without this, the keymap routes keys based on the previous
      // activePane's tab kind (file vs terminal), so a terminal tab
      // clicked on an inactive pane can't receive keystrokes until
      // focus is shuffled with Tab.
      d.onclick = () => { setActivePane(paneId); setActiveTab(paneId, t.tabId); };
      d.oncontextmenu = (ev) => {
        ev.preventDefault();
        showTabMenu(paneId, t, ev.clientX, ev.clientY);
      };
      // Close — not rendered for pinned tabs (unpin first). Hidden at
      // rest, revealed on tab hover.
      if (!t.pinned) {
        const x = document.createElement("span");
        x.className = "close";
        x.innerHTML = `<svg class="glyph"><use href="#icon-close"/></svg>`;
        x.title = "Close tab";
        x.onclick = async (ev) => {
          ev.stopPropagation();
          try { await callUnary("CloseTab", { paneId, tabId: t.tabId }); }
          catch (err) { console.debug("CloseTab:", err.message); }
        };
        d.appendChild(x);
      }
      return d;
    }));
    // Bring the active tab into view if it's currently outside the
    // scroll viewport (e.g. just opened past the right edge or
    // switched-to via the overflow menu / Ctrl+Tab). inline:
    // "nearest" only scrolls the strip when needed — no jump when
    // the tab is already visible.
    if (activeTabEl) activeTabEl.scrollIntoView({ inline: "nearest", block: "nearest" });
    // Hide the "all tabs" overflow button when every tab fits in the
    // strip (no horizontal overflow). Re-evaluated on every render
    // and on resize via the ResizeObserver below.
    updateTabsOverflowBtn(paneId);

    paintList(paneId);
  }

  // Footer activity dots: gray when idle, green when busy. Both live
  // INSIDE their respective buttons (Sync Jobs / F9 Ops Q), so the
  // user can glance at the corner of the screen to see whether
  // anything's happening without opening the queue.
  refreshFooterActivityDots();
  // Foreground progress modal (when one is open). Same data source as
  // the inline toolbar indicator above — kept here so the dialog
  // refreshes on every state delta without polling.
  updateOpProgressDialog();
  // After any full render, the entries / cursor on each pane may have
  // shifted (cwd change, sort, filter, search apply). Give an open
  // quick-viewer a chance to follow.
  if (typeof maybeRefreshQuickViewer === "function") {
    maybeRefreshQuickViewer("left");
    maybeRefreshQuickViewer("right");
  }
}

// Last daemon address received from /api/daemon. Updated on boot and after a
// successful retarget; consulted by the status-dot tooltip + the click-to-
// reconnect dialog.
let currentDaemonAddr = "";

async function fetchDaemonAddr() {
  try {
    const r = await fetch("/api/daemon");
    if (!r.ok) return "";
    const j = await r.json();
    currentDaemonAddr = j.addr || "";
    return currentDaemonAddr;
  } catch { return ""; }
}

async function setDaemonAddr(addr) {
  const r = await fetch("/api/daemon", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ addr }),
  });
  if (!r.ok) throw new Error(await r.text());
  const j = await r.json();
  currentDaemonAddr = j.addr || addr;
  return currentDaemonAddr;
}

function setConnectionStatus(state, message) {
  const dot = document.getElementById("status-dot");
  if (!dot) return;
  dot.dataset.state = state;
  dot.title = message;
}

function humanSize(n) {
  if (n < 1024) return `${n} B`;
  const units = ["K", "M", "G", "T"];
  let u = -1;
  do { n /= 1024; u++; } while (n >= 1024 && u < units.length - 1);
  return `${n.toFixed(1)} ${units[u]}B`;
}

// --- actions --------------------------------------------------------------
async function setActiveTab(paneId, tabId) {
  const tab = state.panes[paneId].tabs.find(t => t.tabId === tabId);
  if (!tab) return;
  // Navigate to the tab's existing cwd. The daemon detects no-op cwd
  // changes and only emits paneActiveTabChanged, which the delta handler
  // services via the cache (instant restore). Don't reloadPane() here —
  // doing so would race the cache restore and force a fresh fetch (e.g.
  // re-running an active SearchEntries walk).
  await callUnary("Navigate", { paneId, tabId, cwd: tab.cwd });
}

// pluginActivators maps a lowercase file extension (with the leading
// ".") to the {scheme, type} of the plugin that handles it. Populated
// from ListPluginsDetail at attach time and refreshed lazily on first
// activation miss. Today's only entry is ".zip" → {scheme:"zip",
// type:"archive"} when the archive-zip plugin is installed.
const pluginActivators = new Map();
// readOnlySchemes tracks which VFS schemes are mounted read-only by
// daemon policy (archive / vm / disk plugins). Used by the renderer to
// flip the path-row's color and disable write toolbar buttons when a
// tab's cwd lives on one of these schemes. The built-in "file" scheme
// is always writable; the SFTP plugin's "remote" type is writable too.
const readOnlySchemes = new Set();
// pluginTypeByScheme maps each plugin scheme to its declared type
// ("remote" / "archive" / "vm" / "disk"). Used by the renderer's
// archive-aware ascend to detect "we're inside an archive mount" for
// any current/future archive scheme without hardcoding scheme names.
const pluginTypeByScheme = new Map();
// pluginPrefixByScheme maps each plugin scheme to the URL-style display
// prefix the plugin reported (e.g. "sftp://", "s3://", "zip:///"). The
// renderer uses it when formatting a VPath for the path-row, tab title,
// "copy path" / "to Notes" actions, etc. Plugins whose VPath already
// encodes a URL (webdav, http) report empty and we render their path
// verbatim.
const pluginPrefixByScheme = new Map();
let pluginActivatorsLoaded = false;

async function loadPluginActivators() {
  try {
    const res = await callUnary("ListPluginsDetail", {});
    pluginActivators.clear();
    readOnlySchemes.clear();
    pluginTypeByScheme.clear();
    pluginPrefixByScheme.clear();
    for (const p of res.plugins || []) {
      if (p.scheme) pluginTypeByScheme.set(p.scheme, p.type || "");
      if (p.scheme && p.displayPrefix) pluginPrefixByScheme.set(p.scheme, p.displayPrefix);
      // Daemon decides read-only-ness now: archive / vm / disk types AND any
      // remote plugin whose declared capabilities omit every write bit (HTTP
      // autoindex is the canonical read-only "remote" case). Trust the flag
      // over our previous type-only heuristic so the path-row orange + write
      // toolbar gating reflect actual writability, not just plugin family.
      if (p.readOnly && p.scheme) readOnlySchemes.add(p.scheme);
      for (const ext of p.extensions || []) {
        const key = String(ext).toLowerCase();
        if (!key) continue;
        pluginActivators.set(key, { scheme: p.scheme, type: p.type });
      }
    }
    // Re-sync UI state for both panes — the read-only flag depends on
    // this map and toolbars/path-rows render differently for it.
    for (const pid of ["left", "right"]) syncPaneToolbar(pid);
    render();
  } catch (err) {
    console.debug("ListPluginsDetail:", err.message);
  } finally {
    pluginActivatorsLoaded = true;
  }
}

// isArchiveScheme reports whether a scheme is served by an archive
// plugin — used by the renderer's ascend logic to apply the
// "<disk-path>!<inner>" path-shape unwinding (exit-the-archive on
// going up from the root).
function isArchiveScheme(scheme) {
  return scheme && pluginTypeByScheme.get(scheme) === "archive";
}

// isReadOnlyCwd reports whether a cwd VPath is on a read-only filesystem.
// The built-in "file" scheme is always writable; everything else is
// read-only iff the plugin's type is in {archive, vm, disk}.
function isReadOnlyCwd(cwd) {
  if (!cwd || !cwd.scheme || cwd.scheme === "file") return false;
  return readOnlySchemes.has(cwd.scheme);
}

// matchPluginActivator returns the {scheme, type} of the plugin that
// should activate on an Enter against entry, or null when nothing
// applies. Only fires for local-filesystem files — plugins read the
// target as an on-disk path.
function matchPluginActivator(e) {
  if (!e || e.isDir || e.__parent) return null;
  if (!e.path || e.path.scheme !== "file" || !e.path.path) return null;
  const name = (e.name || "").toLowerCase();
  // Try the longest extension first ("foo.tar.gz" → ".tar.gz" before ".gz")
  // so multi-segment extensions can be added to plugins later without
  // collision. For now the only entry is ".zip" which is single-segment.
  for (let i = 0; i < name.length; i++) {
    if (name[i] !== ".") continue;
    const ext = name.slice(i);
    const hit = pluginActivators.get(ext);
    if (hit) return hit;
  }
  return null;
}

async function descend(paneId, entry) {
  // Prefer an explicit entry (double-click passes the clicked row) —
  // setCursor is async, so relying on cursorIndex after a click
  // races with the mutation round-trip and picks up the previous
  // cursor on the first double-click.
  const e = entry || entries[paneId][cursorIndex(paneId)];
  if (!e) return;
  if (e.__parent) { await ascend(paneId); return; }
  const tab = activeTab(paneId);
  if (!tab) return;
  // In search mode, double-clicking always CDs: into the dir itself for
  // directory hits, into the file's parent for file hits. That way the
  // search list behaves like a jump-to-folder tool instead of a dead-end.
  const inSearch = !!e.__searchRelPath;
  let target;
  if (e.isDir) {
    target = (e.path && e.path.path)
      ? { scheme: e.path.scheme || "file", path: e.path.path, instanceId: e.path.instanceId || "" }
      : { scheme: "file", path: joinPath(tab.cwd.path, e.name) };
  } else if (inSearch && e.path && e.path.path) {
    const parent = e.path.path.replace(/\/+[^\/]*$/, "") || "/";
    target = { scheme: e.path.scheme || "file", path: parent, instanceId: e.path.instanceId || "" };
  } else {
    // Plugin-driven activation: if a plugin advertises this file's
    // extension (e.g. archive-zip claims ".zip"), mount the file via
    // that plugin and navigate the tab into the resulting cwd.
    if (!pluginActivatorsLoaded) await loadPluginActivators();
    const activator = matchPluginActivator(e);
    if (activator) {
      try {
        const res = await callUnary("MountPluginTarget", {
          scheme: activator.scheme,
          target: e.path.path,
        });
        const cwd = res.cwd || res.mountRoot;
        if (cwd) {
          await callUnary("Navigate", { paneId, tabId: tab.tabId, cwd });
          reloadPane(paneId);
          return;
        }
      } catch (err) { showInfo(err.message); return; }
    }
    // Plain-listing file double-click. Opt-in behavior: only fires
    // OpenFile when the user has enabled "double-click opens file"
    // in the Settings dialog. Default-off so a stray double-click
    // doesn't launch random applications.
    const optIn = (state.settings && state.settings["settings/double_click_opens_file"]) === "true";
    if (optIn && e.path && e.path.path) {
      try { await callUnary("OpenFile", { path: e.path }); }
      catch (err) { showInfo(err.message); }
    }
    return;
  }
  await callUnary("Navigate", { paneId, tabId: tab.tabId, cwd: target });
  reloadPane(paneId);
}

async function ascend(paneId) {
  const tab = activeTab(paneId);
  if (!tab) return;
  const scheme = tab.cwd.scheme || "file";
  const cur = tab.cwd.path;

  // Per-scheme mount-root guards. Going above a remote plugin's mount
  // root would either 500 the daemon or land the user on a synthetic
  // "host list" that doesn't exist in v1 — block those ascents instead.
  if (scheme === "sftp" || scheme === "ftp" || scheme === "s3") {
    // Path shape: /<host-or-bucket>/<remote>. At the one-segment root the
    // parent is "/" — block.
    if ((cur.match(/\//g) || []).length <= 1) return;
  }
  if (scheme === "smb") {
    // Path shape: /<host>/<share>/<remote>. At /<host>/<share> block.
    const trimmed = cur.replace(/\/+$/, "");
    if ((trimmed.match(/\//g) || []).length <= 2) return;
  }
  if (scheme === "webdav" || scheme === "http") {
    // Path shape: <base-url>!<inner>. At <base>!/ block — there's no
    // enclosing local context to fall back to (unlike archives).
    const bang = cur.indexOf("!");
    if (bang >= 0) {
      const inner = cur.slice(bang + 1);
      if (inner === "" || inner === "/") return;
    }
  }

  // Default: strip the last path segment.
  let parent = cur.replace(/\/+[^\/]*$/, "") || "/";
  let nextScheme = scheme;
  let leaving = basename(cur);

  if (isArchiveScheme(scheme)) {
    // Archive path shape: "<disk-path>!<inner>". Three cases:
    //   1. Inside the archive past the root  ("/tmp/foo.zip!/sub/x") →
    //      regex-strip works as-is, stay in the archive scheme.
    //   2. At the archive root  ("/tmp/foo.zip!/" or "/tmp/foo.zip!") →
    //      transition out to the filesystem dir containing the archive,
    //      cursor on the archive's filename.
    //   3. Already inside the archive's first level  ("/tmp/foo.zip!/sub") →
    //      regex-strip yields "/tmp/foo.zip!" which is still the archive
    //      root; let it go through (the plugin normalizes the empty
    //      inner to "/").
    const bang = cur.indexOf("!");
    if (bang >= 0) {
      const inner = cur.slice(bang + 1);          // "" / "/" / "/sub..."
      if (inner === "" || inner === "/") {
        // Case 2: exit the archive.
        const disk = cur.slice(0, bang);
        nextScheme = "file";
        parent = disk.replace(/\/+[^\/]*$/, "") || "/";
        leaving = basename(disk);                 // "foo.tar.gz" → cursor on it
      }
    }
  }

  if (parent === cur && nextScheme === scheme) return;

  // Remember the child we're leaving so the parent listing cursors on it,
  // matching Total Commander / Dolphin "go up" behavior.
  // Carry the plugin instance ID through the parent-navigation: staying
  // on the same plugin scheme means staying on the same plugin process,
  // so the host's instance map can still route the next List call.
  // (Archive case switches scheme to "file" — InstanceID intentionally
  // dropped since we're leaving the plugin altogether.)
  const cwdNext = { scheme: nextScheme, path: parent };
  if (nextScheme === scheme && tab.cwd.instanceId) cwdNext.instanceId = tab.cwd.instanceId;
  await callUnary("Navigate", { paneId, tabId: tab.tabId, cwd: cwdNext });
  if (leaving && leaving !== "/" && leaving !== ".") {
    try { await callUnary("SetTabCursor", { paneId, tabId: tab.tabId, cursorName: leaving }); }
    catch (e) { console.debug("SetTabCursor:", e.message); }
  }
  reloadPane(paneId);
}

function joinPath(a, b) {
  if (a.endsWith("/")) return a + b;
  return a + "/" + b;
}

async function fileOp(kind) {
  const { list: selNames } = currentSelection(activePane);
  const byName = new Map(entries[activePane].filter(e => !e.__parent).map(e => [e.name, e]));
  let targets;
  if (selNames.length > 0) {
    targets = selNames.map(n => byName.get(n)).filter(Boolean);
  } else {
    const cur = entries[activePane][cursorIndex(activePane)];
    if (!cur || cur.__parent) return;
    targets = [cur];
  }
  if (targets.length === 0) return;
  const other = activePane === "left" ? "right" : "left";
  const dest = activeTab(other)?.cwd;
  if (!dest && kind !== "delete") return;
  const label = targets.length === 1 ? `"${targets[0].name}"` : `${targets.length} items`;
  const paths = targets.map(t => t.path);
  const { action, excludes } = await promptOpConfirm(kind, label, (kind !== "delete" && dest) ? dest.path : "");
  if (!action) return;
  try {
    let res = null;
    if (kind === "copy") {
      if (action === "queue") await callUnary("EnqueueCopy", { sources: paths, dest, excludes });
      else            res = await callUnary("StartCopy",     { sources: paths, dest, excludes });
    } else if (kind === "move") {
      if (action === "queue") await callUnary("EnqueueMove", { sources: paths, dest, excludes });
      else            res = await callUnary("StartMove",     { sources: paths, dest, excludes });
    } else if (kind === "delete") {
      // Delete doesn't take excludes — the confirm dialog's filter UI
      // is hidden by the daemon-side ignore of empty arrays anyway.
      if (action === "queue") await callUnary("EnqueueDelete", { targets: paths });
      else            res = await callUnary("StartDelete",     { targets: paths });
    }
    // For immediate (non-queued) ops the daemon returns the OpHandle —
    // pop the foreground progress modal so the user sees per-file
    // updates and can Cancel or push to Background. Queued ops skip
    // the modal; they only surface in the Ops Q list.
    if (res && res.opId) {
      const kindName = ({ copy: "OP_KIND_COPY", move: "OP_KIND_MOVE", delete: "OP_KIND_DELETE" })[kind];
      openOpProgressDialog(res.opId, kindName);
    }
  } catch (err) {
    showInfo(err.message);
  }
  reloadPane(activePane);
  reloadPane(other);
}

async function renameSel() {
  const e = entries[activePane][cursorIndex(activePane)];
  if (!e || e.__parent) return;
  const name = await promptName(`Rename "${e.name}"`, e.name);
  if (!name || name === e.name) return;
  try {
    await callUnary("RenameEntry", { from: e.path, newName: name });
    reloadPane(activePane);
  } catch (err) { showInfo(err.message); }
}

async function newTab(paneId) {
  paneId = paneId || activePane;
  const cwd = activeTab(paneId)?.cwd || { scheme: "file", path: "/" };
  try {
    await callUnary("OpenTab", { paneId, cwd });
  } catch (err) { showInfo(err.message); }
}

async function closeTabById(paneId, tabId) {
  try { await callUnary("CloseTab", { paneId, tabId }); }
  catch (err) { console.debug("CloseTab:", err.message); }
}
async function closeTab() {
  const tab = activeTab(activePane);
  if (!tab) return;
  try {
    await callUnary("CloseTab", { paneId: activePane, tabId: tab.tabId });
  } catch (err) {
    // Daemon rejects closing the last tab with FailedPrecondition — silent
    // no-op is fine for MVP.
    console.debug("CloseTab:", err.message);
  }
}

// --- stash area -----------------------------------------------------------
const stashChips = document.getElementById("stash-chips");

function renderStash() {
  const items = state.stash || [];
  if (items.length === 0) {
    stashChips.replaceChildren(Object.assign(document.createElement("span"), {
      className: "empty", textContent: "drop files/folders here…",
    }));
    return;
  }
  stashChips.replaceChildren(...items.map(it => {
    const p = it.path;
    const chip = document.createElement("span");
    chip.className = "chip" + (it.isDir ? " dir" : "");
    chip.draggable = true;
    // Tooltip prefers the daemon-computed display string when it's set
    // (e.g. "sftp://host/~/work" vs the raw "/host/work"); the chip's
    // visible label is still just the basename.
    chip.title = it.display || p.path;
    const iconId = it.isDir ? "icon-folder" : "icon-file";
    const iconSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    iconSvg.setAttribute("class", "glyph");
    const useEl = document.createElementNS("http://www.w3.org/2000/svg", "use");
    useEl.setAttribute("href", `#${iconId}`);
    iconSvg.appendChild(useEl);
    chip.appendChild(iconSvg);
    const nameSpan = document.createElement("span");
    nameSpan.textContent = basename(p.path);
    chip.appendChild(nameSpan);
    const x = document.createElement("span");
    x.className = "x";
    x.textContent = "×";
    x.title = "Remove from stash";
    x.onclick = async (ev) => {
      ev.stopPropagation();
      try { await callUnary("RemoveFromStash", { paths: [p] }); }
      catch (e) { console.debug("RemoveFromStash:", e.message); }
    };
    chip.appendChild(x);
    chip.addEventListener("dragstart", (ev) => {
      ev.dataTransfer.setData("application/x-commander-paths", JSON.stringify([p]));
      ev.dataTransfer.setData("application/x-commander-source", "stash");
      ev.dataTransfer.effectAllowed = "copyMove";
    });
    return chip;
  }));
}

function basename(path) {
  if (!path) return "";
  const trimmed = path.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx < 0 ? trimmed : trimmed.slice(idx + 1) || trimmed;
}

// resolveSymlinkAbsolute follows one symlink to an absolute path. Used
// by the "copy target path" context-menu item so users get a
// pasteable path regardless of whether readlink() returned a relative
// ("../sbin") or absolute ("/usr/sbin") target. Joins against the
// symlink's parent dir for relative targets, then canonicalizes both
// branches via posix-style .. / . collapsing.
function resolveSymlinkAbsolute(linkPath, target) {
  if (!target) return linkPath || "/";
  const abs = target.startsWith("/") ? target : (() => {
    const lastSlash = (linkPath || "").lastIndexOf("/");
    const dir = lastSlash <= 0 ? "/" : linkPath.substring(0, lastSlash);
    return dir + "/" + target;
  })();
  const parts = abs.split("/");
  const out = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") { out.pop(); continue; }
    out.push(p);
  }
  return "/" + out.join("/");
}

// isSftpTabCwd reports whether a tab's cwd lives on an SFTP-mounted host.
// The daemon now serves remote browsing under a dedicated VFS scheme, so
// this is just a scheme check — no path-shape heuristics needed.
function isSftpTabCwd(cwd) {
  return !!cwd && cwd.scheme === "sftp";
}

// formatCwdPath returns a user-facing path string for a cwd VPath. The
// authoritative source is the daemon-computed `cwd_display` carried on
// the tab record (computed by the registered VFS provider — sftp does
// remote $HOME collapse, archives drop the "!" boundary, local does
// $HOME→~, etc.). For ad-hoc VPaths that aren't tied to a tab — the
// argument here might be tab.cwd OR an entry.path — we look up the
// active tab's cwdDisplay when the input matches, otherwise fall back
// to the old client-side join. Stale renderers attached to an older
// daemon snapshot also fall through to the join, which still produces
// a serviceable string.
function formatCwdPath(cwd) {
  if (!cwd || !cwd.path) return "";
  // Hit the tab cache for tab.cwd values — same scheme + path identifies
  // the tab whose cwdDisplay is canonical for this VPath.
  for (const paneId of ["left", "right"]) {
    const tabs = (state.panes[paneId] && state.panes[paneId].tabs) || [];
    for (const t of tabs) {
      if (!t.cwd || !t.cwdDisplay) continue;
      if (t.cwd.scheme === cwd.scheme && t.cwd.path === cwd.path) {
        return t.cwdDisplay;
      }
    }
  }
  // Fallback for entry paths and stale daemons: prefix-based join.
  if (!cwd.scheme || cwd.scheme === "file") return cwd.path;
  const prefix = pluginPrefixByScheme.get(cwd.scheme) || "";
  if (!prefix) return cwd.path;
  const tail = cwd.path.startsWith("/") ? cwd.path.slice(1) : cwd.path;
  return prefix + tail;
}

function parentDir(path) {
  if (!path) return "";
  const trimmed = path.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  if (idx < 0) return "";
  return idx === 0 ? "/" : trimmed.slice(0, idx);
}

// Stash area as drop target: accept rows dropped in, issue AddToStash.
// Rows dragged out of the stash are accepted by pane .list drop targets below.
stashChips.addEventListener("dragover", (ev) => {
  if (!ev.dataTransfer.types.includes("application/x-commander-paths")) return;
  const src = (ev.dataTransfer.getData("application/x-commander-source") || "").toLowerCase();
  if (src === "stash") return; // chips don't drop back onto themselves
  ev.preventDefault();
  ev.dataTransfer.dropEffect = "copy";
  stashChips.classList.add("drop-hover");
});
stashChips.addEventListener("dragleave", () => stashChips.classList.remove("drop-hover"));
stashChips.addEventListener("drop", async (ev) => {
  stashChips.classList.remove("drop-hover");
  const raw = ev.dataTransfer.getData("application/x-commander-paths");
  const src = (ev.dataTransfer.getData("application/x-commander-source") || "").toLowerCase();
  if (!raw || src === "stash") return;
  ev.preventDefault();
  try {
    const paths = JSON.parse(raw);
    await callUnary("AddToStash", { paths });
  } catch (e) { console.debug("AddToStash:", e.message); }
});

// Pane lists as drop targets: a drop into pane X's list issues a StartCopy
// (or StartMove if the Shift key is held at drop time) of the dragged paths
// into pane X's active tab cwd. Same-pane drops onto their own pane are a
// no-op (dest == source). Types accepted:
//   "application/x-commander-paths"   — JSON array of VPath
//   "application/x-commander-source"  — "list" or "stash"
for (const paneId of ["left", "right"]) {
  const listEl = document.getElementById(`list-${paneId}`);
  // Clicking empty space below the last row activates the pane so
  // keyboard shortcuts (Ctrl+V etc.) land in the right pane without
  // requiring a row click first.
  listEl.addEventListener("click", (ev) => {
    if (ev.target.closest(".row")) return;
    setActivePane(paneId);
  });
  // Right-click on the empty list area (not on a row) → folder-level
  // context menu: paste / mkdir / mkfile / open-in-terminal / refresh.
  // Works whether the list has entries or is entirely empty; rows keep
  // their own row-level menu.
  listEl.addEventListener("contextmenu", (ev) => {
    if (ev.target.closest(".row")) return;
    ev.preventDefault();
    setActivePane(paneId);
    const tab = activeTab(paneId);
    if (!tab || !tab.cwd) return;
    const pasteable = !!(state.clipboard && state.clipboard.paths && state.clipboard.paths.length);
    const items = [
      {
        label: "paste",
        iconId: "icon-paste",
        disabled: !pasteable,
        onClick: () => doPaste(paneId),
      },
      { separator: true },
      { label: "new folder",   iconId: "icon-folder-new", onClick: () => mkdirPrompt(paneId) },
      { label: "new file",     iconId: "icon-file-new",   onClick: () => mkfilePrompt(paneId) },
      { separator: true },
      {
        label: "open in terminal",
        iconId: "icon-terminal",
        onClick: async () => {
          try { await callUnary("LaunchTerminal", { cwd: tab.cwd }); }
          catch (e) { showInfo(e.message); }
        },
      },
      { label: "refresh",      iconId: "icon-refresh",    onClick: () => reloadPane(paneId) },
    ];
    showCtxMenu(ev.clientX, ev.clientY, items);
  });
  listEl.addEventListener("dragover", (ev) => {
    if (!ev.dataTransfer.types.includes("application/x-commander-paths")) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "copy";
    listEl.classList.add("drop-hover");
  });
  listEl.addEventListener("dragleave", (ev) => {
    if (ev.currentTarget.contains(ev.relatedTarget)) return;
    listEl.classList.remove("drop-hover");
  });
  listEl.addEventListener("drop", async (ev) => {
    listEl.classList.remove("drop-hover");
    const raw = ev.dataTransfer.getData("application/x-commander-paths");
    if (!raw) return;
    ev.preventDefault();
    const tab = activeTab(paneId);
    if (!tab) return;
    let paths;
    try { paths = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(paths) || paths.length === 0) return;
    // No-op when every source already lives directly in the drop target —
    // copy/move into the same dir would be either redundant or surprising.
    const destPath = tab.cwd.path;
    const destScheme = tab.cwd.scheme || "file";
    const allSameDest = paths.every(p =>
      (p.scheme || "file") === destScheme && parentDir(p.path) === destPath);
    if (allSameDest) return;
    const label = paths.length === 1 ? `"${basename(paths[0].path)}"` : `${paths.length} items`;
    const op = await promptDropOp(`${label} → ${formatCwdPath(tab.cwd)}`);
    if (!op) return;
    try {
      let res = null;
      if (op === "move")             res = await callUnary("StartMove",   { sources: paths, dest: tab.cwd });
      else if (op === "copy")        res = await callUnary("StartCopy",   { sources: paths, dest: tab.cwd });
      else if (op === "queue-move")        await callUnary("EnqueueMove", { sources: paths, dest: tab.cwd });
      else if (op === "queue-copy")        await callUnary("EnqueueCopy", { sources: paths, dest: tab.cwd });
      if (res && res.opId) {
        openOpProgressDialog(res.opId, op === "move" ? "OP_KIND_MOVE" : "OP_KIND_COPY");
      }
    } catch (e) { showInfo(e.message); }
  });
}

// --- static + / ★ buttons per pane ----------------------------------------
for (const paneId of ["left", "right"]) {
  // Wheel-scroll the tab strip horizontally — vertical wheel deltas
  // are the natural input for "scroll through hidden tabs". The tabs
  // container already has overflow-x: clip / scroll; here we just
  // translate vertical wheels into scrollLeft.
  const tabsStrip = document.getElementById(`tabs-${paneId}`);
  if (tabsStrip) {
    tabsStrip.addEventListener("wheel", (ev) => {
      // Only act on vertical wheels; trackpad horizontal scrolls are
      // already routed by the browser to scrollLeft.
      if (Math.abs(ev.deltaY) < Math.abs(ev.deltaX)) return;
      tabsStrip.scrollLeft += ev.deltaY;
      ev.preventDefault();
    }, { passive: false });
  }

  // ▾ overflow button — lists every tab in this pane as a menu;
  // clicking jumps to that tab. Easier than wheel-scrolling when
  // there are dozens.
  const overflowBtn = document.getElementById(`tabs-overflow-${paneId}`);
  if (overflowBtn) overflowBtn.onclick = (ev) => {
    ev.stopPropagation();
    const tabs = (state.panes[paneId] && state.panes[paneId].tabs) || [];
    const items = tabs.map(t => {
      let iconId;
      if (t.kind === "TAB_KIND_TERMINAL") iconId = "icon-terminal";
      else if (isSftpTabCwd(t.cwd))       iconId = "icon-sftp";
      else                                iconId = "icon-folder";
      const title = t.title || formatCwdPath(t.cwd) || "(tab)";
      return {
        label: title,
        iconId,
        onClick: () => { setActivePane(paneId); setActiveTab(paneId, t.tabId); },
      };
    });
    if (!items.length) items.push({ label: "(no tabs)", disabled: true, onClick: () => {} });
    const r = overflowBtn.getBoundingClientRect();
    showCtxMenu(r.left, r.bottom, items);
  };

  const newTabBtn = document.getElementById(`new-tab-${paneId}`);
  newTabBtn.onclick = () => {
    setActivePane(paneId);
    newTab(paneId);
  };
  // Right-click on "+" offers a picker so the user doesn't have to
  // walk through Connections Manager for a local shell.
  newTabBtn.oncontextmenu = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    setActivePane(paneId);
    const rect = newTabBtn.getBoundingClientRect();
    showCtxMenu(rect.left, rect.bottom, [
      {
        label: "file tab",
        iconId: "icon-folder",
        onClick: () => newTab(paneId),
      },
      {
        label: "terminal tab",
        iconId: "icon-terminal",
        onClick: async () => {
          try { await callUnary("OpenLocalTerminalTab", { paneId, cols: 80, rows: 24 }); }
          catch (e) { showInfo(e.message); }
        },
      },
    ]);
  };
  document.getElementById(`bookmarks-${paneId}`).onclick = (ev) => {
    ev.stopPropagation();
    setActivePane(paneId);
    showBookmarksMenu(paneId, ev.target);
  };
}

function showBookmarksMenu(paneId, anchor) {
  const rect = anchor.getBoundingClientRect();
  const tab  = activeTab(paneId);
  const cwd  = tab && tab.cwd;
  const here = !!(cwd && isBookmarked(cwd));
  const bms  = state.bookmarks || [];
  const items = [
    {
      label: "add",
      iconId: "icon-folder-new",
      disabled: !cwd || here,
      onClick: async () => {
        if (!cwd) return;
        try { await callUnary("AddBookmark", { name: (tab && tab.title) || "", path: cwd }); }
        catch (err) { showInfo(err.message); }
      },
    },
    {
      label: "remove",
      iconId: "icon-trash",
      disabled: !cwd || !here,
      onClick: async () => {
        if (!cwd) return;
        try { await callUnary("RemoveBookmark", { path: cwd }); }
        catch (err) { showInfo(err.message); }
      },
    },
    { separator: true },
  ];
  if (bms.length === 0) {
    items.push({ label: "(no bookmarks)", disabled: true, onClick: () => {} });
  } else {
    for (const b of bms) {
      const scheme = b.path && b.path.scheme;
      items.push({
        label: (b.name && b.name !== b.path?.path) ? `${b.name} — ${b.display || b.path?.path}` : (b.display || b.path?.path),
        iconId: scheme === "file" ? "icon-folder" : "icon-globe",
        onClick: async () => {
          try { await callUnary("OpenTab", { paneId, cwd: b.path }); }
          catch (err) { showInfo(err.message); }
        },
        rightAction: {
          iconId: "icon-close",
          title: "Remove bookmark",
          onClick: async () => {
            try { await callUnary("RemoveBookmark", { path: b.path }); }
            catch (err) { showInfo(err.message); }
          },
        },
      });
    }
  }
  showCtxMenu(rect.left, rect.bottom, items);
}

// --- footer shortcut buttons ----------------------------------------------
const SHORTCUTS = [
  ["F1",  "Props",      () => showProperties(activePane)],
  ["F2",  "Rename",     () => renameSel()],
  ["F3",  "View",       () => viewFile(activePane)],
  ["F4",  "Edit",       () => editFile(activePane)],
  ["F5",  "Copy",       () => fileOp("copy")],
  ["F6",  "Move",       () => fileOp("move")],
  ["F7",  "MkDir",      () => mkdirPrompt(activePane)],
  ["F8",  "Delete",     () => fileOp("delete")],
  ["F9",  "Ops Q",      () => showOpsQueue()],
  ["F10", "Sync Jobs",  () => openSyncPairingsManager()],
];

async function viewFile(paneId) {
  const e = entries[paneId][cursorIndex(paneId)];
  if (!e || e.__parent || e.isDir) return;
  const path = await stageForLocalLaunch(e);
  if (!path) return;
  const kv = state.settings || {};
  const viewer = kv["settings/viewer"] || "vim";
  const list = parseList(kv["settings/viewer_list"], DEFAULT_VIEWERS);
  const entry = list.find(it => it.name === viewer) || { name: viewer, terminal: viewer === "vim" };
  callUnary("LaunchEditor", { path, editor: entry.name, runInTerminal: entry.terminal })
    .catch(err => showInfo(err.message));
}

// stageForLocalLaunch returns a scheme=file VPath for the entry. Local
// entries pass through. Remote entries prompt the user, then call
// DownloadToTemp which streams the file into a fresh /tmp dir on the
// daemon side and returns the resulting local path. Returns null if
// the user declines or the download fails (the caller has already been
// notified in the failure case).
async function stageForLocalLaunch(entry) {
  if (!entry || !entry.path) return null;
  if (!entry.path.scheme || entry.path.scheme === "file") return entry.path;
  const ok = await showConfirm(`"${entry.name}" lives on ${entry.path.scheme}. Download to a temp folder and open it locally?`);
  if (!ok) return null;
  try {
    const res = await callUnary("DownloadToTemp", { path: entry.path });
    return res.localPath || null;
  } catch (e) {
    showInfo("download failed: " + e.message);
    return null;
  }
}

// --- operations queue dialog ---------------------------------------------
const opsQueueDialog  = document.getElementById("ops-queue-dialog");
const opsQueueBody    = document.getElementById("ops-queue-body");
const opsQueueRunAll  = document.getElementById("ops-queue-run-all");
opsQueueRunAll.onclick = async () => {
  for (const op of queuedOps()) {
    try { await callUnary("StartQueuedOp", { opId: op.opId }); }
    catch (e) { console.debug("StartQueuedOp:", e.message); }
  }
};
// Alt-key shortcuts while the Ops Q is open. Native <dialog> traps Tab
// focus inside itself, and keydown bubbles up to dialog — listening
// here keeps the shortcuts scoped (no accidental fires when the Ops Q
// is closed or another modal owns focus).
opsQueueDialog.addEventListener("keydown", (ev) => {
  if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
  const k = ev.key.toLowerCase();
  if (k === "r") { ev.preventDefault(); opsQueueRunAll.click(); }
});

// queuedOps pulls the queued / running / waiting / failed ops out of
// state.ops. An op sticks around in the Ops Q list until it either
// finishes successfully (DONE) or the user explicitly removes it.
// Sort oldest-first so Run-all executes them in creation order.
const OPS_Q_PHASES = new Set([
  "OP_PHASE_QUEUED",
  "OP_PHASE_RUNNING",
  "OP_PHASE_PAUSED",
  "OP_PHASE_WAITING_PROMPT",
  "OP_PHASE_FAILED",
]);
function queuedOps() {
  return Object.values(state.ops || {})
    .filter(o => OPS_Q_PHASES.has(o.phase))
    .sort((a, b) => (a.startedAt || "").localeCompare(b.startedAt || ""));
}

function opKindLabel(k) {
  if (k === "OP_KIND_COPY")   return "copy";
  if (k === "OP_KIND_MOVE")   return "move";
  if (k === "OP_KIND_DELETE") return "delete";
  return k || "op";
}

// opKindIconId returns the sprite id for an op kind. Copy/move reuse the
// toolbar copy/cut glyphs; delete uses the trash glyph.
function opKindIconId(k) {
  switch (k) {
    case "OP_KIND_COPY":   return "icon-copy";
    case "OP_KIND_MOVE":   return "icon-cut";
    case "OP_KIND_DELETE": return "icon-trash";
  }
  return "icon-file";
}

function renderOpsQueueBody() {
  const ops = queuedOps();
  const anyRunnable = ops.some(o => o.phase === "OP_PHASE_QUEUED");
  opsQueueRunAll.disabled = !anyRunnable;
  if (ops.length === 0) {
    opsQueueBody.innerHTML =
      `<div style="color:var(--fg-dim);font-size:12px;padding:12px;text-align:center">empty</div>`;
    return;
  }
  opsQueueBody.replaceChildren(...ops.map((op, i) => {
    const row = document.createElement("div");
    // Separator only between rows — skip the last one so a single op
    // doesn't render a lonely floating divider underneath itself.
    const sep = i < ops.length - 1 ? "border-bottom:1px solid var(--border-subtle);" : "";
    row.style.cssText = `display:grid;grid-template-columns:24px 1fr 70px auto auto auto auto;gap:8px;padding:6px 8px;${sep}font-size:12px;align-items:center`;
    const kind = document.createElement("span");
    kind.title = opKindLabel(op.kind);
    kind.innerHTML = `<svg class="glyph"><use href="#${opKindIconId(op.kind)}"/></svg>`;
    kind.style.cssText = "color:var(--accent);display:inline-flex;align-items:center;justify-content:center";
    const body = document.createElement("span");
    body.style.cssText = "display:inline-flex;align-items:center;gap:6px;min-width:0;overflow:hidden";
    const srcs = (op.sources || []).map(s => basename(s.path)).join(", ");
    const srcEl = document.createElement("span");
    srcEl.textContent = srcs;
    srcEl.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
    body.appendChild(srcEl);
    if (op.kind === "OP_KIND_DELETE") {
      const skull = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      skull.setAttribute("class", "glyph");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "#icon-skull");
      skull.appendChild(use);
      body.appendChild(skull);
      body.title = srcs;
    } else {
      const destPath = (op.dest && op.dest.path) || "";
      const rest = document.createElement("span");
      rest.textContent = " → " + destPath;
      rest.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
      body.appendChild(rest);
      body.title = srcs + " → " + destPath;
    }
    // Sync-spawned ops carry a pairing id so the renderer can tag them
    // with the pairing name. Looked up against state.syncPairings (kept
    // live by the Attach mutation stream).
    if (op.syncPairingId) {
      const p = (state.syncPairings || []).find(x => x.id === op.syncPairingId);
      const label = p && p.name ? p.name : op.syncPairingId;
      const tag = document.createElement("span");
      tag.textContent = ` (sync: ${label})`;
      tag.style.cssText = "color:var(--accent);font-size:10px;white-space:nowrap;flex:0 0 auto";
      body.appendChild(tag);
    }
    const phase = document.createElement("span");
    phase.textContent = opPhaseLabel(op.phase);
    phase.style.cssText = "color:var(--fg-dim);font-size:10px;text-transform:uppercase;letter-spacing:0.5px";
    // (N msgs) chip — resume-time decisions (source changed, no
    // ranged-read support, dest-deleted notices) live on op.messages.
    // Tiny chip next to the phase label so the user knows to open
    // Details for the full log without us widening the Ops Q row.
    if (op.messages && op.messages.length > 0) {
      const chip = document.createElement("span");
      chip.textContent = `(${op.messages.length} msg${op.messages.length === 1 ? "" : "s"})`;
      chip.title = op.messages.join("\n");
      chip.style.cssText = "margin-left:4px;color:var(--accent);font-size:10px;cursor:default";
      phase.appendChild(chip);
    }
    // ctl column: Pause for RUNNING, Resume for PAUSED, empty otherwise.
    // Pause/Resume is in-memory only on the daemon side — the goroutine
    // blocks on WaitIfPaused between buffer reads, so a daemon restart
    // forgets where it was. See features.md "cross-restart resume" TODO.
    const ctl = document.createElement("span");
    ctl.style.cssText = "display:inline-flex;align-items:center;justify-content:center;width:24px";
    if (op.phase === "OP_PHASE_RUNNING") {
      const pauseBtn = document.createElement("button");
      pauseBtn.className = "icon-btn";
      pauseBtn.title = "Pause";
      pauseBtn.innerHTML = `<svg class="glyph"><use href="#icon-pause"/></svg>`;
      pauseBtn.onclick = async () => {
        try { await callUnary("ControlOp", { opId: op.opId, action: "OP_CONTROL_PAUSE" }); }
        catch (e) { showInfo(e.message); }
      };
      ctl.appendChild(pauseBtn);
    } else if (op.phase === "OP_PHASE_PAUSED") {
      const resumeBtn = document.createElement("button");
      resumeBtn.className = "icon-btn";
      resumeBtn.title = "Resume";
      resumeBtn.innerHTML = `<svg class="glyph"><use href="#icon-play"/></svg>`;
      resumeBtn.onclick = async () => {
        try { await callUnary("ControlOp", { opId: op.opId, action: "OP_CONTROL_RESUME" }); }
        catch (e) { showInfo(e.message); }
      };
      ctl.appendChild(resumeBtn);
    }
    // While the op is queued: ▶ Run button → kicks it off.
    // While running / paused / waiting on a prompt: ≣ Details → pops
    // the foreground progress modal (current file + Cancel / Background).
    // Terminal phases (DONE / FAILED / CANCELLED) leave it disabled.
    const run = document.createElement("button");
    run.className = "icon-btn";
    if (op.phase === "OP_PHASE_RUNNING" ||
        op.phase === "OP_PHASE_PAUSED" ||
        op.phase === "OP_PHASE_WAITING_PROMPT") {
      run.title = "Details";
      run.innerHTML = `<svg class="glyph"><use href="#icon-info"/></svg>`;
      run.onclick = () => {
        // Keep the Ops Q dialog open underneath — the user wants to
        // inspect ops one at a time and bounce back via Escape. The
        // browser stacks <dialog>.showModal() instances natively.
        openOpProgressDialog(op.opId, op.kind);
      };
    } else {
      run.title = "Run";
      run.innerHTML = `<svg class="glyph"><use href="#icon-play"/></svg>`;
      run.disabled = op.phase !== "OP_PHASE_QUEUED";
      run.onclick = async () => {
        try { await callUnary("StartQueuedOp", { opId: op.opId }); }
        catch (e) { showInfo(e.message); }
      };
    }
    const del = document.createElement("button");
    del.className = "icon-btn";
    del.title = "Remove";
    del.innerHTML = `<svg class="glyph"><use href="#icon-trash"/></svg>`;
    del.onclick = async () => {
      try {
        await callUnary("ControlOp", { opId: op.opId, action: "OP_CONTROL_CANCEL" });
      } catch (e) { showInfo(e.message); }
    };
    // Operation type label at the tail of the row. For sync-spawned
    // ops we show "sync" (overriding the underlying OP_KIND_COPY) so
    // the user can tell at a glance which rows belong to a folder-sync
    // pairing vs an ad-hoc copy.
    const opType = document.createElement("span");
    opType.textContent = op.syncPairingId ? "sync" : opKindLabel(op.kind).toLowerCase();
    opType.style.cssText = "color:var(--fg-dim);font-size:10px;text-transform:uppercase;letter-spacing:0.5px;padding-left:6px;border-left:1px solid var(--border-subtle);min-width:46px;text-align:right";
    row.append(kind, body, phase, ctl, run, del, opType);
    return row;
  }));
}

function opPhaseLabel(p) {
  switch (p) {
    case "OP_PHASE_QUEUED":         return "queued";
    case "OP_PHASE_RUNNING":        return "running";
    case "OP_PHASE_PAUSED":         return "paused";
    case "OP_PHASE_WAITING_PROMPT": return "prompt";
    case "OP_PHASE_FAILED":         return "failed";
    case "OP_PHASE_DONE":           return "done";
    case "OP_PHASE_CANCELLED":      return "cancelled";
  }
  return "";
}

function showOpsQueue() {
  renderOpsQueueBody();
  opsQueueDialog.showModal();
}

async function editFile(paneId) {
  const e = entries[paneId][cursorIndex(paneId)];
  if (!e || e.__parent || e.isDir) return;
  const path = await stageForLocalLaunch(e);
  if (!path) return;
  const kv = state.settings || {};
  const editor = kv["settings/editor"] || "vim";
  const list = parseList(kv["settings/editor_list"], DEFAULT_EDITORS);
  const entry = list.find(it => it.name === editor) || { name: editor, terminal: editor === "vim" };
  callUnary("LaunchEditor", { path, editor: entry.name, runInTerminal: entry.terminal })
    .catch(err => showInfo(err.message));
}
(function buildShortcutBar() {
  // F-keys split across two slots: F1–F8 go into #shortcut-bar on the
  // left, F9 (Ops Q) into #shortcut-bar-right on the far right of the
  // footer, past the ops-progress readout.
  const left  = document.getElementById("shortcut-bar");
  const right = document.getElementById("shortcut-bar-right");
  const leftBtns  = [];
  const rightBtns = [];
  for (const [key, label, handler] of SHORTCUTS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.key = key;
    // F9 (Ops Q) + F10 (Sync Jobs) get a leading activity dot — gray
    // when idle, glowing green while their underlying work is
    // running. Placed BEFORE the key chip so both buttons read
    // "[• dot] F9 Ops Q" left-to-right.
    if (key === "F9" || key === "F10") {
      const dot = document.createElement("span");
      dot.className = "sb-dot";
      dot.dataset.target = key === "F9" ? "ops" : "sync";
      btn.appendChild(dot);
    }
    const k = document.createElement("b");
    k.textContent = key;
    btn.appendChild(k);
    const lbl = document.createElement("span");
    lbl.className = "sc-label";
    lbl.textContent = label;
    btn.appendChild(lbl);
    btn.title = `${key} — ${label}`;
    btn.onclick = () => handler();
    (key === "F9" || key === "F10" ? rightBtns : leftBtns).push(btn);
  }
  left.replaceChildren(...leftBtns);
  right.replaceChildren(...rightBtns);
})();

// refreshFooterActivityDots toggles the gray↔green state of the two
// status-bar dots (Sync Jobs + F9 Ops Q). Called from render() so it
// rides every state delta — no separate polling.
function refreshFooterActivityDots() {
  const opsActive = Object.values(state.ops || {}).some(o =>
    o.phase === "OP_PHASE_RUNNING" || o.phase === "OP_PHASE_WAITING_PROMPT");
  const syncActive = (state.syncPairings || []).some(p => p.lastRunStatus === "running");
  const opsDot  = document.querySelector('[data-key="F9"] .sb-dot[data-target="ops"]');
  const syncDot = document.querySelector('[data-key="F10"] .sb-dot[data-target="sync"]');
  if (opsDot) {
    opsDot.classList.toggle("active", opsActive);
    opsDot.title = opsActive ? "Operations running" : "No operations running";
  }
  if (syncDot) {
    syncDot.classList.toggle("active", syncActive);
    syncDot.title = syncActive ? "Sync job running" : "No sync job running";
  }
}

// refreshOpsQButton updates the F9 shortcut's label with the queued-op
// count in parens when there are pending queued ops: "Ops Q (3)".
function refreshOpsQButton() {
  // F9 lives in the right-side shortcut slot now, not #shortcut-bar.
  const btn = document.querySelector('[data-key="F9"]');
  if (!btn) return;
  const n = Object.values(state.ops || {}).filter(o => o.phase === "OP_PHASE_QUEUED").length;
  const lbl = btn.querySelector(".sc-label");
  if (!lbl) return;
  lbl.textContent = n > 0 ? `Ops Q (${n})` : "Ops Q";
}

// --- theme ----------------------------------------------------------------
const themeSelect = document.getElementById("theme-select");
function applyTheme() {
  const t = state.theme || "dark";
  document.body.dataset.theme = t;
  if (themeSelect && themeSelect.value !== t) themeSelect.value = t;
}
themeSelect.addEventListener("change", async () => {
  try { await callUnary("SetTheme", { theme: themeSelect.value }); }
  catch (err) { console.debug("SetTheme:", err.message); }
});

// Settings / Connections manager — placeholder handlers. The full Settings
// panel and Connections dialog are tracked as follow-up features.
// Settings dialog: shared-state-backed preferences. Theme round-trips
// through SetTheme (its own RPC); every other key goes through
// SetSetting(key, value), which writes to the daemon's Settings.kv map
// and persists to state.json. That makes these choices visible to
// Fyne + every other attached web renderer — the "TMUX-for-commander"
// invariant.
// Request-a-feature button: opens the user's default mail client via
// mailto: with the maintainer + subject prefilled. The "REQ: " prefix
// mirrors the "FIX: " convention used elsewhere so the maintainer's
// inbox filters cleanly on subject.
const requestFeatureBtn = document.getElementById("request-feature-btn");
if (requestFeatureBtn) requestFeatureBtn.addEventListener("click", () => {
  const subject = "REQ: new [fix existing] feature: [FEATURE-NAME]";
  const body = "Hey, I like the commander, I would like to suggest to\n\n...\n\n";
  window.location.href =
    "mailto:codemodify@linux.com" +
    "?subject=" + encodeURIComponent(subject) +
    "&body=" + encodeURIComponent(body);
});

// Help button: shows a single table of every keyboard shortcut the
// renderer wires up. SOURCE OF TRUTH is the keydown handler at the
// bottom of this file — keep this list in sync when adding shortcuts.
const HELP_SHORTCUTS = [
  ["Navigation", [
    ["Tab",                "switch between panes"],
    ["Enter",              "open file / enter folder at cursor"],
    ["Backspace",          "go up one level"],
    ["Alt+Left",           "back (browser-style history)"],
    ["Alt+Right",          "forward (browser-style history)"],
    ["Alt+Up",             "go up one level"],
    ["Ctrl+Left",          "open cursor folder in the LEFT pane"],
    ["Ctrl+Right",         "open cursor folder in the RIGHT pane"],
    ["Arrow Up / Down",    "move cursor by one row"],
    ["PageUp / PageDown",  "move cursor by ten rows"],
    ["Home / End",         "jump to first / last entry"],
    ["printable keys",     "type-to-search (jumps cursor to first match)"],
  ]],
  ["File operations", [
    ["F1",                 "properties"],
    ["F2",                 "rename selection"],
    ["F3",                 "view file in configured viewer"],
    ["F4",                 "edit file in configured editor"],
    ["F5",                 "copy selection to other pane"],
    ["F6",                 "move selection to other pane"],
    ["F7",                 "create new folder"],
    ["F8 / Delete",        "delete selection"],
    ["Space",              "compute folder size at cursor"],
    ["Alt+Shift+Enter",    "compute folder size for every folder in pane"],
    ["Esc",                "cancel active pane overlay (search / bulk compute)"],
  ]],
  ["Clipboard", [
    ["Ctrl+A",             "select all"],
    ["Ctrl+C",             "copy selection to clipboard"],
    ["Ctrl+X",             "cut selection to clipboard"],
    ["Ctrl+V",             "paste from clipboard"],
    ["Ctrl+Shift+C",       "copy (terminal-aware text copy)"],
    ["Ctrl+Shift+V",       "paste (terminal-aware text paste)"],
  ]],
  ["Tabs & windows", [
    ["Ctrl+T",             "new tab in active pane"],
    ["Ctrl+W",             "close active tab"],
    ["Ctrl+Shift+T",       "open local terminal tab in active pane"],
    ["Ctrl+Q",             "toggle quick-viewer in the other pane"],
  ]],
  ["Operations queue", [
    ["F9",                 "open Ops Q dialog"],
    ["F10",                "open Sync Jobs manager"],
    ["Alt+R (in Ops Q)",   "run every queued operation"],
  ]],
  ["Dialogs", [
    ["Esc",                "dismiss the current dialog"],
  ]],
];

const helpDialog = document.getElementById("help-dialog");
const helpBtn = document.getElementById("help-btn");
function renderHelpShortcuts() {
  const table = document.getElementById("help-shortcuts-table");
  if (!table) return;
  table.innerHTML = "";
  // Section-then-rows layout: a section row precedes each group, then
  // one row per shortcut. Keys are rendered as <kbd> chips.
  for (const [section, rows] of HELP_SHORTCUTS) {
    const sec = document.createElement("tr");
    sec.className = "section";
    const sc = document.createElement("td");
    sc.colSpan = 2;
    sc.textContent = section;
    sec.appendChild(sc);
    table.appendChild(sec);
    for (const [keys, desc] of rows) {
      const tr = document.createElement("tr");
      const kt = document.createElement("td");
      kt.className = "key";
      // Each "+"-joined part becomes its own <kbd>; "/" splits an
      // either-or alternative. Other separators (e.g. "(in Ops Q)")
      // stay as plain text.
      const parts = keys.split(/(\s+\/\s+|\s+)/);
      for (const p of parts) {
        if (!p) continue;
        if (p.includes("+") && !p.includes(" ")) {
          for (const segment of p.split("+")) {
            const k = document.createElement("kbd");
            k.textContent = segment;
            kt.appendChild(k);
            kt.appendChild(document.createTextNode("+"));
          }
          kt.removeChild(kt.lastChild); // trailing "+"
        } else if (/^[A-Z][a-z]+\d*$|^F\d{1,2}$|^[A-Z]$|^\d+$/.test(p)) {
          const k = document.createElement("kbd");
          k.textContent = p;
          kt.appendChild(k);
        } else {
          kt.appendChild(document.createTextNode(p));
        }
      }
      const dt = document.createElement("td");
      dt.className = "desc";
      dt.textContent = desc;
      tr.append(kt, dt);
      table.appendChild(tr);
    }
  }
}
if (helpBtn) helpBtn.addEventListener("click", () => {
  renderHelpShortcuts();
  helpDialog.showModal();
});
helpDialog.querySelector(".dlg-x").onclick = () => helpDialog.close();

const settingsDialog = document.getElementById("settings-dialog");
document.getElementById("settings-btn").onclick = () => {
  applySettingsToDialog();
  refreshSettingsPluginsSection();
  settingsDialog.showModal();
};
document.getElementById("settings-close").onclick = () => settingsDialog.close();
const settingsViewer       = document.getElementById("settings-viewer");
const settingsEditor       = document.getElementById("settings-editor");
const settingsTerminal     = document.getElementById("settings-terminal");
const settingsSshClient    = document.getElementById("settings-ssh-client");
const settingsCompare      = document.getElementById("settings-compare");
const settingsDblOpen      = document.getElementById("settings-dblclick-open");
const settingsFtVideo         = document.getElementById("settings-ft-video");
const settingsFtAudio         = document.getElementById("settings-ft-audio");
const settingsFtPictures      = document.getElementById("settings-ft-pictures");
const settingsFtDocuments     = document.getElementById("settings-ft-documents");
const settingsFtDiskImages    = document.getElementById("settings-ft-disk_images");
const settingsFtArchives      = document.getElementById("settings-ft-archives");
const settingsFtCoding        = document.getElementById("settings-ft-coding");
const settingsFtCodingFolders = document.getElementById("settings-ft-coding_folders");

// Default viewer/editor lists — used when the shared Settings.kv map
// has no entry yet. Stored as a JSON array of {name, terminal} so
// each entry can remember whether it needs a TTY (vim = yes, code =
// no). A legacy comma-separated value is accepted as a fallback for
// older settings; it's rewritten on the next save.
const DEFAULT_VIEWERS = [{ name: "vim", terminal: true }, { name: "vscode", terminal: false }];
const DEFAULT_EDITORS = [{ name: "vim", terminal: true }, { name: "vscode", terminal: false }];
// Terminal entries don't need the terminal flag — they ARE the terminal.
// Empty default list: when the user hasn't set anything, the daemon falls
// back to $TERMINAL / its built-in candidate scan.
const DEFAULT_TERMINALS = [];
// Compare tools: most are GUI (meld, kdiff3, diffuse) — only vimdiff
// needs a TTY. The `terminal` flag rides through LaunchCompare so the
// daemon wraps the spawn in $TERMINAL -e when needed.
const DEFAULT_COMPARES = [
  { name: "meld",    terminal: false },
  { name: "kdiff3",  terminal: false },
  { name: "diffuse", terminal: false },
  { name: "vimdiff", terminal: true  },
];
// SSH clients: ssh / plink need a TTY; putty.exe is a GUI app that
// owns its own window. The daemon's pickSshClient looks up the
// selected name in this list to decide the terminal-wrap behavior.
const DEFAULT_SSH_CLIENTS = [
  { name: "ssh",       terminal: true  },
  { name: "putty.exe", terminal: false },
  { name: "plink.exe", terminal: true  },
];

// File-type groups for the op-confirm "exclude" checkboxes. Each
// stored as a comma-separated list under settings/file_types_<group>.
// All groups EXCEPT coding_folders hold extensions (no leading dot)
// that the daemon matches case-insensitively as `*.<ext>` globs.
// coding_folders entries are plain basenames (e.g. "node_modules") so
// the recursive copy walker skips the whole subtree by name.
const DEFAULT_FT = {
  video:          "mp4,mkv,avi,mov,webm,m4v,mpg,mpeg,wmv,flv,3gp",
  audio:          "mp3,flac,wav,aac,ogg,m4a,wma,opus,ape",
  pictures:       "jpg,jpeg,png,gif,bmp,webp,svg,tiff,tif,heic,raw,ico",
  documents:      "pdf,doc,docx,xls,xlsx,ppt,pptx,odt,ods,odp,txt,rtf,md,epub,mobi",
  disk_images:    "iso,img,vhd,vhdx,vmdk,qcow2,qcow,vdi,dmg,bin,cue,nrg,toast,wim,udf",
  archives:       "zip,7z,rar,tar,gz,bz2,xz,tgz,tbz2,txz,lz,lzma,zst,cab,arj,ace,lzh,z,sit",
  coding:         "js,mjs,cjs,ts,jsx,tsx,py,pyi,go,rs,c,h,cpp,cc,cxx,hpp,hh,java,kt,kts,swift,rb,php,cs,m,mm,sh,bash,zsh,fish,sql,html,htm,css,scss,sass,less,json,jsonc,yaml,yml,xml,toml,ini,lua,pl,r,scala,clj,cljs,ex,exs,elm,dart,vue,svelte,asm,s,ipynb,proto",
  coding_folders: "node_modules,target,dist,build,out,bin,obj,.venv,venv,env,__pycache__,.pytest_cache,.mypy_cache,.tox,.cache,.gradle,.idea,.vscode,Pods,DerivedData,bower_components,.next,.nuxt,.parcel-cache,.turbo,vendor,deps,_build,coverage,.nyc_output,.terraform,cmake-build-debug,cmake-build-release",
};
function fileTypeExtensions(group) {
  const kv = state.settings || {};
  const raw = (kv["settings/file_types_" + group] || DEFAULT_FT[group] || "").trim();
  return raw.split(",").map(s => s.trim().replace(/^\./, "").toLowerCase()).filter(Boolean);
}
function fileTypeGlobs(group) {
  const items = fileTypeExtensions(group);
  // coding_folders entries are folder basenames matched literally;
  // wrapping them in *. would turn "node_modules" into "*.node_modules"
  // which matches nothing.
  if (group === "coding_folders") return items;
  return items.map(ext => "*." + ext);
}
// customGroupNames returns the user-defined group IDs from
// settings/file_types_custom_groups (CSV). Built-in groups are
// excluded from this list — they live as their own static settings
// keys and have their own UI rows.
function customGroupNames() {
  const kv = state.settings || {};
  const raw = (kv["settings/file_types_custom_groups"] || "").trim();
  return raw.split(",").map(s => s.trim()).filter(Boolean);
}
function customGroupLabel(name) {
  // Internal IDs are lowercase / kebabish; display them with the first
  // letter uppercased so the dialog reads naturally.
  return name.charAt(0).toUpperCase() + name.slice(1);
}
function saveCustomGroupList(names) {
  return callUnary("SetSetting", {
    key:   "settings/file_types_custom_groups",
    value: names.join(","),
  }).catch(err => console.debug("SetSetting:", err.message));
}
function isValidCustomGroupName(n) {
  // Slug-style: lowercase letters / digits / _ / -; not a built-in.
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(n)) return false;
  if (Object.prototype.hasOwnProperty.call(DEFAULT_FT, n)) return false;
  return true;
}

function parseList(raw, fallback) {
  if (!raw) return fallback.slice();
  // Prefer JSON. Fall back to legacy CSV where no entry carries a
  // terminal flag (defaults to false unless the name is "vim").
  try {
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) {
      const out = arr
        .map(it => typeof it === "string"
          ? { name: it, terminal: it === "vim" }
          : { name: String(it && it.name || "").trim(), terminal: !!(it && it.terminal) })
        .filter(it => it.name);
      return out.length ? out : fallback.slice();
    }
  } catch {}
  const out = raw.split(",").map(s => s.trim()).filter(Boolean)
    .map(n => ({ name: n, terminal: n === "vim" }));
  return out.length ? out : fallback.slice();
}

function encodeList(list) { return JSON.stringify(list); }

function fillSelect(sel, list, current) {
  sel.replaceChildren(...list.map(it => {
    const opt = document.createElement("option");
    opt.value = it.name;
    opt.textContent = it.terminal ? `${it.name}  (terminal)` : it.name;
    return opt;
  }));
  const names = list.map(it => it.name);
  if (current && names.includes(current)) sel.value = current;
}

// applySettingsToDialog hydrates the viewer/editor selects + toggles
// from the shared Settings.kv map. Called when the dialog opens and
// on every settingsChanged mutation so a change made in Fyne or
// another browser tab reflects here immediately.
function applySettingsToDialog() {
  const kv = state.settings || {};
  const viewers = parseList(kv["settings/viewer_list"], DEFAULT_VIEWERS);
  const editors = parseList(kv["settings/editor_list"], DEFAULT_EDITORS);
  fillSelect(settingsViewer, viewers, kv["settings/viewer"] || viewers[0]);
  fillSelect(settingsEditor, editors, kv["settings/editor"] || editors[0]);
  if (settingsTerminal) {
    const terminals = parseList(kv["settings/terminal_list"], DEFAULT_TERMINALS);
    if (terminals.length === 0) {
      // No user-configured terminals — show a single "(auto)" placeholder
      // so the dropdown isn't empty. Picking it tells the daemon "fall
      // back to env/auto-detect" by clearing settings/terminal.
      settingsTerminal.replaceChildren(Object.assign(document.createElement("option"), {
        value: "",
        textContent: "(auto: $TERMINAL)",
      }));
      settingsTerminal.value = "";
    } else {
      fillSelect(settingsTerminal, terminals, kv["settings/terminal"] || terminals[0].name);
    }
  }
  if (settingsCompare) {
    const compares = parseList(kv["settings/compare_list"], DEFAULT_COMPARES);
    fillSelect(settingsCompare, compares, kv["settings/compare"] || compares[0].name);
  }
  if (settingsSshClient) {
    const sshClients = parseList(kv["settings/ssh_client_list"], DEFAULT_SSH_CLIENTS);
    fillSelect(settingsSshClient, sshClients, kv["settings/ssh_client"] || sshClients[0].name);
  }
  if (settingsDblOpen) settingsDblOpen.checked = kv["settings/double_click_opens_file"] === "true";
  // Pre-populate with the saved value, or the built-in default if the
  // user has never edited this group. Showing the defaults as actual
  // values (not just placeholder) lets users append extra extensions
  // ("…,xyz") without having to retype the whole list from memory.
  if (settingsFtVideo)         settingsFtVideo.value         = kv["settings/file_types_video"]          || DEFAULT_FT.video;
  if (settingsFtAudio)         settingsFtAudio.value         = kv["settings/file_types_audio"]          || DEFAULT_FT.audio;
  if (settingsFtPictures)      settingsFtPictures.value      = kv["settings/file_types_pictures"]       || DEFAULT_FT.pictures;
  if (settingsFtDocuments)     settingsFtDocuments.value     = kv["settings/file_types_documents"]      || DEFAULT_FT.documents;
  if (settingsFtDiskImages)    settingsFtDiskImages.value    = kv["settings/file_types_disk_images"]    || DEFAULT_FT.disk_images;
  if (settingsFtArchives)      settingsFtArchives.value      = kv["settings/file_types_archives"]       || DEFAULT_FT.archives;
  if (settingsFtCoding)        settingsFtCoding.value        = kv["settings/file_types_coding"]         || DEFAULT_FT.coding;
  if (settingsFtCodingFolders) settingsFtCodingFolders.value = kv["settings/file_types_coding_folders"] || DEFAULT_FT.coding_folders;
  renderSettingsCustomFtRows();
}

// renderSettingsCustomFtRows rebuilds the user-defined group rows
// inside #settings-ft-custom-rows. Called from applySettingsToDialog
// so re-opening the dialog picks up edits from any other renderer
// instance (matches the built-in viewer/editor list flow).
function renderSettingsCustomFtRows() {
  const wrap = document.getElementById("settings-ft-custom-rows");
  if (!wrap) return;
  const kv = state.settings || {};
  const names = customGroupNames();
  wrap.replaceChildren();
  for (const name of names) {
    const label = document.createElement("label");
    label.setAttribute("for", "settings-ft-custom-" + name);
    label.style.cssText = "color:var(--fg-dim)";
    label.textContent = customGroupLabel(name);
    const input = document.createElement("input");
    input.type  = "text";
    input.id    = "settings-ft-custom-" + name;
    input.value = kv["settings/file_types_custom_" + name] || "";
    input.placeholder = "ext1,ext2,…";
    input.style.cssText = "width:100%;box-sizing:border-box;background:var(--input-bg);color:var(--fg);border:1px solid var(--border-subtle);border-radius:3px;padding:4px 6px;font:inherit;font-size:12px;outline:none";
    input.addEventListener("change", () => {
      callUnary("SetSetting", { key: "settings/file_types_custom_" + name, value: input.value.trim() })
        .catch(err => console.debug("SetSetting:", err.message));
    });
    // Remove button (trash) drops the group entirely — clears its
    // value and rebuilds the custom-groups index. No confirm prompt;
    // re-adding the same name restores any other-pane state.
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "icon-btn";
    removeBtn.title = "Remove " + customGroupLabel(name);
    removeBtn.innerHTML = `<svg class="glyph"><use href="#icon-trash"/></svg>`;
    removeBtn.addEventListener("click", async () => {
      const next = customGroupNames().filter(n => n !== name);
      await saveCustomGroupList(next);
      await callUnary("SetSetting", { key: "settings/file_types_custom_" + name, value: "" })
        .catch(err => console.debug("SetSetting:", err.message));
      renderSettingsCustomFtRows();
    });
    wrap.append(label, input, removeBtn);
  }
}

const settingsFtAddBtn = document.getElementById("settings-ft-add");
if (settingsFtAddBtn) settingsFtAddBtn.addEventListener("click", async () => {
  const raw = await promptName("Custom group name (lowercase, no spaces — e.g. fonts, research)", "");
  if (!raw) return;
  const name = raw.trim().toLowerCase();
  if (!isValidCustomGroupName(name)) {
    showInfo("Invalid group name: use lowercase letters/digits/underscore/dash, and don't reuse a built-in name");
    return;
  }
  if (customGroupNames().includes(name)) {
    showInfo("That group already exists");
    return;
  }
  await saveCustomGroupList([...customGroupNames(), name]);
  renderSettingsCustomFtRows();
});

// File-type group inputs: commit on blur. Per-group reset button
// restores the built-in default both on screen and via SetSetting so
// the daemon's persisted value matches what the user sees.
for (const [el, group] of [
  [settingsFtVideo,         "video"],
  [settingsFtAudio,         "audio"],
  [settingsFtPictures,      "pictures"],
  [settingsFtDocuments,     "documents"],
  [settingsFtDiskImages,    "disk_images"],
  [settingsFtArchives,      "archives"],
  [settingsFtCoding,        "coding"],
  [settingsFtCodingFolders, "coding_folders"],
]) {
  if (!el) continue;
  el.addEventListener("change", () => {
    callUnary("SetSetting", { key: "settings/file_types_" + group, value: el.value.trim() })
      .catch(err => console.debug("SetSetting:", err.message));
  });
  const resetBtn = document.getElementById("settings-ft-" + group + "-reset");
  if (resetBtn) resetBtn.addEventListener("click", () => {
    el.value = DEFAULT_FT[group];
    callUnary("SetSetting", { key: "settings/file_types_" + group, value: DEFAULT_FT[group] })
      .catch(err => console.debug("SetSetting:", err.message));
  });
}

settingsViewer.addEventListener("change", () => {
  callUnary("SetSetting", { key: "settings/viewer", value: settingsViewer.value })
    .catch(err => console.debug("SetSetting:", err.message));
});
settingsEditor.addEventListener("change", () => {
  callUnary("SetSetting", { key: "settings/editor", value: settingsEditor.value })
    .catch(err => console.debug("SetSetting:", err.message));
});
if (settingsTerminal) settingsTerminal.addEventListener("change", () => {
  callUnary("SetSetting", { key: "settings/terminal", value: settingsTerminal.value })
    .catch(err => console.debug("SetSetting:", err.message));
});
if (settingsSshClient) {
  settingsSshClient.addEventListener("change", () => {
    callUnary("SetSetting", { key: "settings/ssh_client", value: settingsSshClient.value })
      .catch(err => console.debug("SetSetting:", err.message));
  });
}
if (settingsCompare) {
  settingsCompare.addEventListener("change", () => {
    callUnary("SetSetting", { key: "settings/compare", value: settingsCompare.value })
      .catch(err => console.debug("SetSetting:", err.message));
  });
}
if (settingsDblOpen) settingsDblOpen.addEventListener("change", () => {
  callUnary("SetSetting", {
    key: "settings/double_click_opens_file",
    value: settingsDblOpen.checked ? "true" : "false",
  }).catch(err => console.debug("SetSetting:", err.message));
});

// Add / remove helpers for the viewer / editor lists. Entries are
// stored as a JSON array of {name, terminal} under settings/*_list.
async function addListEntry(listKey, selectedKey, sel, defaults) {
  const { name, terminal } = await promptEditorEntry();
  if (!name) return;
  const kv = state.settings || {};
  const current = parseList(kv[listKey], defaults);
  if (current.some(it => it.name === name)) return; // no duplicates
  current.push({ name, terminal });
  try {
    await callUnary("SetSetting", { key: listKey, value: encodeList(current) });
    await callUnary("SetSetting", { key: selectedKey, value: name });
  } catch (e) { showInfo(e.message); }
}

async function removeListEntry(listKey, selectedKey, sel, defaults) {
  const kv = state.settings || {};
  const current = parseList(kv[listKey], defaults);
  const victim = sel.value;
  if (!victim) return;
  const next = current.filter(it => it.name !== victim);
  const replacementName = (next[0] && next[0].name) || (defaults[0] && defaults[0].name) || "";
  try {
    await callUnary("SetSetting", { key: listKey, value: encodeList(next) });
    if (!next.some(it => it.name === (kv[selectedKey] || ""))) {
      await callUnary("SetSetting", { key: selectedKey, value: replacementName });
    }
  } catch (e) { showInfo(e.message); }
}

// promptEditorEntry pops the same input dialog used for Mkdir/rename
// but with a "Run in terminal" checkbox exposed via a temporary
// sibling node. Returns { name, terminal } — empty name cancels.
function promptEditorEntry() {
  return new Promise(async (resolve) => {
    // Inject a transient terminal-toggle into the input dialog; its
    // scope is this single prompt session so we remove it after.
    const field = document.getElementById("input-field");
    const wrap  = field.parentElement;
    const row   = document.createElement("label");
    row.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;margin-top:8px;cursor:pointer";
    const cb    = document.createElement("input");
    cb.type     = "checkbox";
    cb.id       = "input-terminal-toggle";
    cb.style.margin = "0";
    const span  = document.createElement("span");
    span.textContent = "Run in terminal";
    row.appendChild(cb);
    row.appendChild(span);
    wrap.appendChild(row);
    const cleanup = () => { if (row.parentNode) row.parentNode.removeChild(row); };
    const name = await promptName("Add entry (command or binary)", "");
    const terminal = cb.checked;
    cleanup();
    resolve({ name: (name || "").trim(), terminal });
  });
}

const settingsViewerAdd   = document.getElementById("settings-viewer-add");
const settingsViewerDel   = document.getElementById("settings-viewer-del");
const settingsEditorAdd   = document.getElementById("settings-editor-add");
const settingsEditorDel   = document.getElementById("settings-editor-del");
const settingsTerminalAdd = document.getElementById("settings-terminal-add");
const settingsTerminalDel = document.getElementById("settings-terminal-del");
if (settingsViewerAdd) settingsViewerAdd.onclick = () => addListEntry("settings/viewer_list", "settings/viewer", settingsViewer, DEFAULT_VIEWERS);
if (settingsViewerDel) settingsViewerDel.onclick = () => removeListEntry("settings/viewer_list", "settings/viewer", settingsViewer, DEFAULT_VIEWERS);
if (settingsEditorAdd) settingsEditorAdd.onclick = () => addListEntry("settings/editor_list", "settings/editor", settingsEditor, DEFAULT_EDITORS);
if (settingsEditorDel) settingsEditorDel.onclick = () => removeListEntry("settings/editor_list", "settings/editor", settingsEditor, DEFAULT_EDITORS);
// Terminals don't carry a "run in terminal" flag — just a plain name prompt.
async function addTerminalEntry() {
  const name = await promptName("Add terminal (command or binary)", "");
  if (!name) return;
  const kv = state.settings || {};
  const current = parseList(kv["settings/terminal_list"], DEFAULT_TERMINALS);
  if (current.some(it => it.name === name)) return;
  current.push({ name, terminal: false });
  try {
    await callUnary("SetSetting", { key: "settings/terminal_list", value: encodeList(current) });
    await callUnary("SetSetting", { key: "settings/terminal",      value: name });
  } catch (e) { showInfo(e.message); }
}
if (settingsTerminalAdd) settingsTerminalAdd.onclick = addTerminalEntry;
if (settingsTerminalDel) settingsTerminalDel.onclick = () => removeListEntry("settings/terminal_list", "settings/terminal", settingsTerminal, DEFAULT_TERMINALS);

const settingsCompareAdd   = document.getElementById("settings-compare-add");
const settingsCompareDel   = document.getElementById("settings-compare-del");
const settingsSshClientAdd = document.getElementById("settings-ssh-client-add");
const settingsSshClientDel = document.getElementById("settings-ssh-client-del");
if (settingsCompareAdd)   settingsCompareAdd.onclick   = () => addListEntry("settings/compare_list",    "settings/compare",    settingsCompare,    DEFAULT_COMPARES);
if (settingsCompareDel)   settingsCompareDel.onclick   = () => removeListEntry("settings/compare_list", "settings/compare",    settingsCompare,    DEFAULT_COMPARES);
if (settingsSshClientAdd) settingsSshClientAdd.onclick = () => addListEntry("settings/ssh_client_list", "settings/ssh_client", settingsSshClient, DEFAULT_SSH_CLIENTS);
if (settingsSshClientDel) settingsSshClientDel.onclick = () => removeListEntry("settings/ssh_client_list", "settings/ssh_client", settingsSshClient, DEFAULT_SSH_CLIENTS);

// --- Settings dialog: Plugins section --------------------------------------
// Lists every discovered FS plugin with its config-file path and a copy
// button. Calls ListPluginsDetail which spawns each plugin (or hits the
// host's cache) so config_path comes from the plugin's own ConfigPath()
// — daemon doesn't bake in scheme-specific knowledge.
async function refreshSettingsPluginsSection() {
  const list = document.getElementById("settings-plugins-list");
  if (!list) return;
  list.replaceChildren(Object.assign(document.createElement("div"), {
    style: "opacity:0.7",
    textContent: "Loading…",
  }));
  let plugins = [];
  try {
    const res = await callUnary("ListPluginsDetail", {});
    plugins = res.plugins || [];
  } catch (e) {
    list.replaceChildren(Object.assign(document.createElement("div"), {
      style: "color:var(--accent)",
      textContent: "Failed to load: " + e.message,
    }));
    return;
  }
  if (plugins.length === 0) {
    list.replaceChildren(Object.assign(document.createElement("div"), {
      style: "opacity:0.7",
      textContent: "(no plugins installed; drop binaries in <UserConfigDir>/commander/plugins/)",
    }));
    return;
  }
  list.replaceChildren(...plugins.map(p => buildPluginSettingsRow(p)));
}

function buildPluginSettingsRow(p) {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;gap:8px;padding:4px 0";

  // Plugin-supplied icon (raw SVG bytes, base64'd over the JSON wire).
  // Slot has fixed width even when the plugin shipped no glyph so rows
  // line up vertically across mixed-icon-set installs.
  const iconSlot = document.createElement("div");
  iconSlot.style.cssText = "flex:0 0 18px;display:inline-flex;align-items:center;justify-content:center";
  const svgStr = decodePluginIcon(p.iconSvg);
  if (svgStr) {
    iconSlot.innerHTML = svgStr;
    const svg = iconSlot.querySelector("svg");
    if (svg) {
      svg.classList.add("glyph");
      svg.style.width = "16px";
      svg.style.height = "16px";
    }
  }
  row.appendChild(iconSlot);

  const name = document.createElement("div");
  name.style.cssText = "flex:0 0 140px;font-weight:600";
  name.textContent = `${(p.type || "").toUpperCase()} · ${(p.scheme || "").toUpperCase()}`;
  row.appendChild(name);

  // Extensions: comma-joined list in a fixed-width slot. Long lists
  // (the tar plugin advertises 8) truncate with the full list available
  // on hover via the title attribute. Plugins with no extensions —
  // typically the remote / non-archive ones — render an em-dash so the
  // column stays visually aligned across rows.
  const exts = document.createElement("div");
  exts.style.cssText = "flex:0 0 200px;font-family:monospace;font-size:11px;color:var(--fg-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
  if (p.extensions && p.extensions.length > 0) {
    const joined = p.extensions.join(", ");
    exts.textContent = joined;
    exts.title = joined;
  } else {
    exts.textContent = "—";
  }
  row.appendChild(exts);

  // Path shown in the row: prefer the plugin's native config (e.g.
  // ~/.ssh/config for SFTP) when present, else fall back to the
  // commander-managed .conf the daemon parses for menu entries.
  const editablePath = p.configPath || p.commanderConfigPath || "";
  const cfg = document.createElement("div");
  cfg.style.cssText = "flex:1 1 auto;font-family:monospace;color:var(--fg-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
  cfg.title = editablePath;
  cfg.textContent = editablePath || "(no config file)";
  row.appendChild(cfg);

  // Copy / Edit buttons only make sense for remote plugins — archive
  // plugins don't have a user-edited entry list, so we'd be showing
  // affordances that don't do anything useful.
  if (p.type === "remote") {
    if (editablePath) {
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "icon-btn";
      copy.title = "Copy path";
      copy.innerHTML = `<svg class="glyph"><use href="#icon-copy"/></svg>`;
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(editablePath);
          copy.classList.add("active");
          setTimeout(() => copy.classList.remove("active"), 700);
        } catch (e) { showInfo("Copy failed: " + e.message); }
      };
      row.appendChild(copy);
    }

    // edit external — open the raw .conf in the user's configured editor.
    if (editablePath) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "icon-btn";
      edit.title = "edit external";
      edit.innerHTML = `<svg class="glyph"><use href="#icon-edit"/></svg>`;
      edit.onclick = () => editPluginConfig(editablePath);
      row.appendChild(edit);
    }

    // edit internal — open the structured form modal.
    const editStruct = document.createElement("button");
    editStruct.type = "button";
    editStruct.className = "icon-btn";
    editStruct.title = "edit internal";
    editStruct.innerHTML = `<svg class="glyph"><use href="#icon-form-edit"/></svg>`;
    editStruct.onclick = () => openPluginConfigEditor(null, p.scheme);
    row.appendChild(editStruct);
  }

  return row;
}

// editPluginConfig launches the user-configured editor (Settings →
// Editor) on the plugin's config file. Same plumbing as F4 over a row
// in the file pane: looks up settings/editor + the matching entry's
// terminal flag, then calls LaunchEditor with the file path.
function editPluginConfig(configPath) {
  const kv = state.settings || {};
  const name = kv["settings/editor"] || "vim";
  const list = parseList(kv["settings/editor_list"], DEFAULT_EDITORS);
  const entry = list.find(it => it.name === name) || { name, terminal: name === "vim" };
  callUnary("LaunchEditor", {
    path: { scheme: "file", path: configPath },
    editor: entry.name,
    runInTerminal: entry.terminal,
  }).catch(err => showInfo(err.message));
}
for (const paneId of ["left", "right"]) {
  const btn = document.getElementById(`connections-${paneId}`);
  if (btn) btn.onclick = (ev) => {
    ev.stopPropagation();
    setActivePane(paneId);
    showConnectionsMenu(paneId, btn);
  };
}

// showConnectionsMenu opens a dropdown anchored under the connections
// button. Top-level entries are built dynamically:
//
//   SSH                — terminal launcher; one row per ~/.ssh/config host
//                        with int/ext actions (NOT a plugin — uses the
//                        daemon's openssh + PTY subsystem).
//   <each FS plugin>   — one submenu per discovered VFS plugin. Each
//                        submenu's contents come from a hand-edited
//                        config file under ~/.config/commander/ (SFTP
//                        also chains in ~/.ssh/config).
//   Local Terminal     — flat entry that spawns the login shell.
async function showConnectionsMenu(paneId, anchor) {
  let plugins = [];
  let hosts = [];
  let sshConfigPath = "";
  let targetsByScheme = {};
  try {
    // Load discovered plugins + ssh_config hosts (still needed for the SSH
    // terminal-launcher submenu; FS plugins use the plugin-driven
    // ListPluginTargets path below).
    const [pluginsRes, hostsRes] = await Promise.all([
      callUnary("ListPlugins", {}),
      callUnary("ListSshHosts", {}),
    ]);
    plugins = (pluginsRes.plugins || []).filter(p => p && p.scheme);
    hosts = hostsRes.hosts || [];
    sshConfigPath = hostsRes.configPath || "";

    // Only request target enumeration for plugins that actually appear
    // in the Connections Manager submenu (archive plugins activate via
    // Enter on a file, not a menu entry). Each ListPluginTargets RPC
    // spawns a transient plugin process so trimming archives here saves
    // ~half the per-open latency on a full install.
    const menuPlugins = plugins.filter(p => p.type !== "archive" && p.type !== "local");
    const targetCalls = await Promise.all(menuPlugins.map(p =>
      callUnary("ListPluginTargets", { scheme: p.scheme })
        .then(res => [p.scheme, res.targets || []])
        .catch(() => [p.scheme, []])
    ));
    for (const [scheme, targets] of targetCalls) targetsByScheme[scheme] = targets;
  } catch (e) {
    showInfo(e.message);
    return;
  }

  const launchLocal = async () => {
    try {
      await callUnary("OpenLocalTerminalTab", { paneId, cols: 80, rows: 24 });
    } catch (err) { showInfo(err.message); }
  };

  // Filter out plugin types that don't belong in the Connections Manager:
  //   - "local"   never appears in ListPlugins (built-in, not a plugin) but
  //               is excluded explicitly so future shenanigans can't leak it.
  //   - "archive" is activated transparently — pressing Enter on a .zip /
  //               .tar.gz / .7z opens its contents inline instead of going
  //               through a connection menu.
  plugins = plugins.filter(p => p.type !== "archive" && p.type !== "local");

  // Stable order: type → scheme. Both are user-visible labels so a
  // consistent ordering matters even with one plugin per type.
  plugins.sort((a, b) => {
    const t = (a.type || "").localeCompare(b.type || "");
    return t !== 0 ? t : (a.scheme || "").localeCompare(b.scheme || "");
  });

  const items = [
    { label: "SSH",  iconId: "icon-ssh",  children: buildSshTerminalChildren(paneId, hosts, sshConfigPath) },
    { separator: true },
    { label: "Local Terminal", iconId: "icon-terminal", onClick: launchLocal },
    { separator: true },
  ];
  for (const p of plugins) {
    // Plugins ship their own SVG glyph via Init; the daemon relays the raw
    // bytes (base64'd over the JSON wire). When absent we fall back to the
    // built-in sprite for the scheme so older plugins still render.
    const svg = decodePluginIcon(p.iconSvg);
    items.push({
      label: pluginMenuLabel(p),
      iconSvg: svg,
      iconId: svg ? undefined : schemeIconId(p.scheme),
      children: buildPluginChildren(paneId, p.scheme, targetsByScheme[p.scheme] || []),
    });
  }

  const rect = anchor.getBoundingClientRect();
  showCtxMenu(rect.left, rect.bottom, items);
}

// pluginMenuLabel formats a Connections Manager top-level entry for a
// discovered plugin. We show just the scheme (`SFTP`, `S3`, `WebDAV`,
// …) — the type token was redundant since archive / disk / vm plugins
// don't appear in this menu anyway (archive activation happens via
// Enter on a file; vm / disk land elsewhere when implemented). Dropping
// it removes the "looks like a partial binary name" feel of the
// previous "REMOTE · SFTP" form.
function pluginMenuLabel(p) {
  return schemeLabel(p.scheme);
}

function pluginTypeLabel(type) {
  switch (type) {
    case "remote":  return "REMOTE";
    case "archive": return "ARCHIVE";
    case "vm":      return "VM";
    case "disk":    return "DISK";
  }
  return type ? type.toUpperCase() : "";
}

// schemeLabel turns a scheme identifier into a menu-friendly label.
// Falls back to upper-case so unknown plugins still look intentional.
function schemeLabel(scheme) {
  switch (scheme) {
    case "sftp": return "SFTP";
    case "smb":  return "SMB";
    case "nfs":  return "NFS";
    case "s3":   return "S3";
    case "ftp":  return "FTP";
    case "webdav": return "WebDAV";
  }
  return scheme.toUpperCase();
}

// decodePluginIcon turns the plugin-supplied raw SVG bytes (base64 over the
// JSON Connect wire) back into an SVG string we can drop into the DOM.
// Returns "" when the plugin shipped no icon — callers then fall back to a
// built-in sprite. Tolerant of strings already in raw "<svg…>" form so we
// don't mis-decode if the wire format ever switches to text.
function decodePluginIcon(field) {
  if (!field) return "";
  if (typeof field !== "string") return "";
  if (field.startsWith("<")) return field;
  try {
    const bytes = Uint8Array.from(atob(field), c => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

// schemeIconId maps known schemes to their sprite glyph; everything
// else falls back to the generic SFTP icon (any cloud / network FS
// shape works there).
function schemeIconId(scheme) {
  if (scheme === "sftp") return "icon-sftp";
  return "icon-sftp";
}

// buildSshTerminalChildren renders the SSH submenu rows: per-host int/ext
// terminal launchers. Independent of FS plugins — uses openssh on the
// daemon's host plus the terminal manager. The first row is a disabled
// header carrying the parsed config file path so users can see where
// the entries below come from (mirrors the FS-plugin section headers).
function buildSshTerminalChildren(paneId, hosts, configPath) {
  const out = [];
  if (configPath) {
    out.push({
      label: configPath,
      disabled: true, inert: true, header: true,
      onClick: () => {},
      rightAction: {
        iconId: "icon-edit",
        title: "edit external",
        onClick: () => editPluginConfig(configPath),
      },
    });
  }
  if (hosts.length === 0) {
    out.push({ label: "(no hosts in ~/.ssh/config)", disabled: true, onClick: () => {} });
    return out;
  }
  for (const h of hosts) {
    const launchInternal = async () => {
      try { await callUnary("OpenTerminalTab", { paneId, sshAlias: h.alias, cols: 80, rows: 24 }); }
      catch (err) { showInfo(err.message); }
    };
    const launchExternal = async () => {
      try { await callUnary("LaunchTerminal", { sshAlias: h.alias }); }
      catch (err) { showInfo(err.message); }
    };
    out.push({
      label: h.alias,
      inert: true,
      rightActions: [
        { iconId: "icon-play", label: "int", color: "green", title: "Open in internal terminal (new tab)", onClick: launchInternal },
        { iconId: "icon-play", label: "ext", color: "green", title: "Open in external terminal (detached)", onClick: launchExternal },
      ],
    });
  }
  return out;
}

// buildPluginChildren renders the submenu for one FS plugin. The daemon
// sends a flat list pre-grouped by `section`; the renderer turns it
// into section blocks separated by a thin rule. A row whose `target`
// is empty is a section header marker — display its label as a
// disabled, inert row so the user sees which file the entries below
// come from. When a section has no entries (file empty / all
// commented out) we surface a single italic "(no entries — edit the
// file above)" placeholder so the empty submenu doesn't read as a bug.
function buildPluginChildren(paneId, scheme, targets) {
  const out = [];
  let lastSection = null;
  let entriesInSection = 0;
  const flushEmptySection = () => {
    if (lastSection !== null && entriesInSection === 0) {
      out.push({
        label: "(no entries — edit the file above)",
        disabled: true,
        inert: true,
        onClick: () => {},
      });
    }
  };
  for (const t of targets) {
    const section = t.section || "";
    if (!t.target) {
      // Section header marker. Before opening the new section, flush a
      // placeholder for any previous section that ended up empty.
      flushEmptySection();
      if (out.length > 0) out.push({ separator: true });
      out.push({
        label: t.displayName || section || "",
        disabled: true,
        inert: true,
        header: true,
        onClick: () => {},
        // Two affordances on each header:
        //   "edit external" — opens this header's file in the user's
        //     configured editor. The header label IS the file path.
        //   "edit internal" — opens the structured form modal that
        //     edits the plugin's commander-managed entries.
        rightActions: [
          {
            iconId: "icon-edit",
            title: "edit external",
            onClick: () => editPluginConfig(section),
          },
          {
            iconId: "icon-form-edit",
            title: "edit internal",
            onClick: () => openPluginConfigEditor(paneId, scheme),
          },
        ],
      });
      lastSection = section;
      entriesInSection = 0;
      continue;
    }
    if (section !== lastSection) {
      // Targets arrived without a preceding header (plugin doesn't
      // emit one) — start the section without a header but still
      // separate it from the previous block.
      if (out.length > 0) out.push({ separator: true });
      lastSection = section;
      entriesInSection = 0;
    }
    out.push(buildPluginTargetItem(paneId, scheme, t));
    entriesInSection++;
  }
  flushEmptySection();
  return out;
}

// --- plugin connection editor --------------------------------------------
// Structured per-plugin form editor opened from each plugin's submenu.
// Talks to the daemon's GetPluginConfigSchema / SetPluginConfigEntries
// RPCs; daemon owns the on-disk file format.
const pcdDialog = document.getElementById("plugin-config-dialog");
const pcdTitle  = document.getElementById("pcd-title");
const pcdPath   = document.getElementById("pcd-path");
const pcdError  = document.getElementById("pcd-error");
const pcdList   = document.getElementById("pcd-list-items");
const pcdForm   = document.getElementById("pcd-form");
const pcdAdd    = document.getElementById("pcd-add");
const pcdSave   = document.getElementById("pcd-save");
const pcdCancel = document.getElementById("pcd-cancel");
const pcdExternal = document.getElementById("pcd-open-external");
const pcdClose  = pcdDialog.querySelector(".dlg-x");

// Editor state is module-scoped so the various button handlers can read
// it without re-fetching from the DOM.
let pcdState = null;

async function openPluginConfigEditor(paneId, scheme) {
  try {
    const res = await callUnary("GetPluginConfigSchema", { scheme });
    pcdState = {
      paneId,
      scheme,
      path: res.configPath || "",
      fields: res.fields || [],
      entries: (res.entries || []).map(e => ({
        name: e.name || "",
        values: { ...(e.values || {}) },
      })),
      selectedIndex: null,
    };
  } catch (err) {
    showInfo(err.message);
    return;
  }
  pcdTitle.textContent = `Edit ${schemeLabel(scheme)} connections`;
  pcdPath.textContent  = pcdState.path;
  pcdError.textContent = "";
  if (pcdState.entries.length > 0) pcdState.selectedIndex = 0;
  renderPcdList();
  renderPcdForm();
  pcdDialog.showModal();
}

function renderPcdList() {
  pcdList.innerHTML = "";
  pcdState.entries.forEach((e, idx) => {
    const div = document.createElement("div");
    div.className = "pcd-item" + (idx === pcdState.selectedIndex ? " selected" : "");
    div.textContent = e.name || "(unnamed)";
    div.onclick = () => {
      pcdState.selectedIndex = idx;
      renderPcdList();
      renderPcdForm();
    };
    pcdList.appendChild(div);
  });
}

function renderPcdForm() {
  pcdForm.innerHTML = "";
  if (pcdState.selectedIndex == null || pcdState.entries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "pcd-form-empty";
    empty.innerHTML = `Select an entry on the left, or click <b>+ Add new</b>.`;
    pcdForm.appendChild(empty);
    return;
  }
  const entry = pcdState.entries[pcdState.selectedIndex];
  for (const field of pcdState.fields) {
    const row = document.createElement("div");
    row.className = "pcd-field";
    const label = document.createElement("label");
    label.textContent = field.label;
    if (field.required) {
      const star = document.createElement("span");
      star.className = "pcd-req";
      star.textContent = "*";
      label.appendChild(star);
    }
    const input = document.createElement("input");
    input.type = field.kind === "number" ? "number"
              : field.kind === "password" ? "password" : "text";
    input.placeholder = field.placeholder || "";
    input.value = isNameField(field.id, pcdState.scheme)
      ? entry.name
      : (entry.values[field.id] || "");
    input.oninput = () => {
      if (isNameField(field.id, pcdState.scheme)) {
        entry.name = input.value;
        renderPcdList();
      } else {
        entry.values[field.id] = input.value;
      }
    };
    row.appendChild(label);
    row.appendChild(input);
    pcdForm.appendChild(row);
    if (field.help) {
      const help = document.createElement("div");
      help.className = "pcd-field-help";
      help.textContent = field.help;
      pcdForm.appendChild(help);
    }
  }
  const del = document.createElement("button");
  del.type = "button";
  del.className = "pcd-delete";
  del.textContent = "Delete entry";
  del.onclick = () => {
    pcdState.entries.splice(pcdState.selectedIndex, 1);
    pcdState.selectedIndex = pcdState.entries.length > 0 ? 0 : null;
    renderPcdList();
    renderPcdForm();
  };
  pcdForm.appendChild(del);
}

// isNameField identifies the field whose value IS the entry's display
// name (the left-hand side of `name = target` lines, or the Alias for
// SFTP). The daemon's schema definitions match this convention.
function isNameField(id, scheme) {
  if (scheme === "sftp") return id === "alias";
  if (scheme === "gdrive") return id === "label";
  return id === "name";
}

pcdAdd.addEventListener("click", () => {
  pcdState.entries.push({ name: "", values: {} });
  pcdState.selectedIndex = pcdState.entries.length - 1;
  renderPcdList();
  renderPcdForm();
  // Focus the name field for the new entry.
  setTimeout(() => {
    const first = pcdForm.querySelector("input");
    if (first) first.focus();
  }, 0);
});

pcdExternal.addEventListener("click", () => {
  if (!pcdState || !pcdState.path) return;
  // Reuse the same Settings → Editor lookup F4 uses on file rows, so
  // the .conf file opens in whatever editor the user has configured.
  editPluginConfig(pcdState.path);
});

pcdCancel.addEventListener("click", () => pcdDialog.close());
pcdClose.addEventListener("click",  () => pcdDialog.close());

pcdSave.addEventListener("click", async () => {
  pcdError.textContent = "";
  try {
    await callUnary("SetPluginConfigEntries", {
      scheme: pcdState.scheme,
      entries: pcdState.entries.map(e => ({ name: e.name, values: e.values })),
    });
    pcdDialog.close();
  } catch (err) {
    pcdError.textContent = err.message.replace(/^SetPluginConfigEntries: \d+\s*/, "");
  }
});

function buildPluginTargetItem(paneId, scheme, t) {
  const target = t.target;
  const baseLabel = t.displayName || target;
  // Per-tab plugin instances: clicking a row always spawns a fresh
  // session in a new tab. There's no longer any shared "mounted" state
  // to surface (no ● dot, no ✕ disconnect — closing the tab tears its
  // dedicated plugin process down).
  return {
    label: baseLabel,
    subtitle: t.subtitle ? `(${t.subtitle})` : "",
    onClick: async () => {
      // Plugin Mount can take seconds (SSH handshake, OAuth refresh,
      // S3 STS, etc.). Pop the pane overlay right away so the user
      // sees "we're working on it" instead of an unresponsive UI.
      const ctrl = showPaneOverlay(paneId, `Connecting via ${scheme}…`);
      try {
        const res = await callUnary("MountPluginTarget", { scheme, target });
        const cwd = res.cwd || res.mountRoot;
        await callUnary("OpenTab", { paneId, cwd });
      } catch (err) {
        showInfo(err.message);
      } finally {
        // Only hide if no one else (e.g. the subsequent reloadPane
        // triggered by the new tab's cwd) has taken over the overlay.
        hidePaneOverlay(paneId, ctrl);
      }
    },
  };
}


// --- keyboard capture toggle ----------------------------------------------
// Icon button in the header. When active (default), keydown events are
// swallowed and dispatched as commander shortcuts; when off, they pass
// through to the browser. State persists via localStorage.
const captureKeysBtn = document.getElementById("capture-keys-btn");
let captureKeysOn = localStorage.getItem("captureKeys") !== "false";
function applyCaptureKeysBtn() {
  captureKeysBtn.classList.toggle("active", captureKeysOn);
}
applyCaptureKeysBtn();
captureKeysBtn.addEventListener("click", () => {
  captureKeysOn = !captureKeysOn;
  localStorage.setItem("captureKeys", String(captureKeysOn));
  applyCaptureKeysBtn();
});

// --- notes scratchpad -----------------------------------------------------
// Header button toggles a dialog with one big textarea bound to the
// daemon's workspace-wide `notes` string (saved in state.json). Edits
// persist via SetNotes after a brief debounce so we don't hit the daemon
// per keystroke; the daemon's own AutoSave debouncer further coalesces
// writes to disk.
const notesBtn      = document.getElementById("notes-btn");
const notesDialog   = document.getElementById("notes-dialog");
const notesTextarea = document.getElementById("notes-text");
const notesStatus   = document.getElementById("notes-status");
const notesCloseBtn = document.getElementById("notes-close");
let notesSaveTimer = 0;
let notesLastSent  = "";

function openNotesDialog() {
  // Sync textarea from current state every open — the daemon may have
  // received edits from another renderer or restored a saved value.
  notesTextarea.value = state.notes || "";
  notesLastSent = notesTextarea.value;
  if (notesStatus) notesStatus.textContent = "";
  notesDialog.showModal();
  // Focus + place caret at the end so users can start appending without
  // a mouse click.
  setTimeout(() => {
    notesTextarea.focus();
    notesTextarea.setSelectionRange(notesTextarea.value.length, notesTextarea.value.length);
  }, 0);
}

if (notesBtn) notesBtn.addEventListener("click", openNotesDialog);
if (notesCloseBtn) notesCloseBtn.addEventListener("click", () => {
  flushNotes();
  notesDialog.close();
});

// Send-on-pause: 400ms after the last keystroke we push to the daemon.
// Also flush on dialog close (above), on dialog cancel (Esc), and on
// page hide (tab close / refresh) so a fast Ctrl+W doesn't drop edits.
function scheduleNotesSave() {
  clearTimeout(notesSaveTimer);
  notesSaveTimer = setTimeout(flushNotes, 400);
}
function flushNotes() {
  clearTimeout(notesSaveTimer);
  if (!notesTextarea) return;
  const v = notesTextarea.value;
  if (v === notesLastSent) return;
  notesLastSent = v;
  if (notesStatus) notesStatus.textContent = "Saving…";
  callUnary("SetNotes", { notes: v })
    .then(() => { if (notesStatus) notesStatus.textContent = "Saved"; })
    .catch(err => { if (notesStatus) notesStatus.textContent = "Error: " + err.message; });
}
if (notesTextarea) {
  notesTextarea.addEventListener("input", scheduleNotesSave);
  // Esc on the dialog dispatches a "cancel" event; flush before close.
  notesDialog.addEventListener("cancel", flushNotes);
}
window.addEventListener("pagehide", flushNotes);

// --- compare (meld) -------------------------------------------------------
// One toolbar button that shells out to meld. The compare type is
// inferred from the focused row in each pane:
//   - both dirs (or both "..") → folder diff against those dirs
//   - both files               → file diff against those files
//   - mixed                    → error
// meld is a local GUI app, so both panes must be on the local FS.
const compareBtn = document.getElementById("compare-btn");

function focusedComparePath(paneId) {
  const t = activeTab(paneId);
  if (!t || !t.cwd) return { err: paneId + " pane has no active tab" };
  if (t.cwd.scheme !== "file") return { err: "Compare is local only, switch tabs" };
  const row = entries[paneId] && entries[paneId][cursorIndex(paneId)];
  if (!row) return { err: "Compare: focus a row in the " + paneId + " pane first" };
  // "__parent" (the ".." row) means "compare the CWD itself".
  if (row.__parent) return { path: t.cwd.path, isDir: true };
  const path = t.cwd.path.endsWith("/") ? t.cwd.path + row.name : t.cwd.path + "/" + row.name;
  return { path, isDir: !!row.isDir };
}

if (compareBtn) compareBtn.addEventListener("click", async () => {
  const l = focusedComparePath("left");
  if (l.err) { showInfo(l.err); return; }
  const r = focusedComparePath("right");
  if (r.err) { showInfo(r.err); return; }
  if (l.isDir !== r.isDir) {
    showInfo("Compare: both sides must be the same kind — one is a folder, the other a file");
    return;
  }
  const kv = state.settings || {};
  const list = parseList(kv["settings/compare_list"], DEFAULT_COMPARES);
  const toolName = (kv["settings/compare"] || (list[0] && list[0].name) || "meld").trim();
  const entry = list.find(it => it.name === toolName) || { name: toolName, terminal: toolName === "vimdiff" };
  try {
    await callUnary("LaunchCompare", {
      left:  { scheme: "file", path: l.path },
      right: { scheme: "file", path: r.path },
      tool:           entry.name,
      runInTerminal:  entry.terminal,
    });
  } catch (e) { showInfo(e.message); }
});

// --- download from URL ----------------------------------------------------
// Toolbar button opens a multi-group dialog. Each protocol has its own
// URL input + mirror/exclusions controls and its own download button.
// FTP and HTTP(s) are live; torrent / magnet are TODO placeholders.
// Mirror mode passes excludes as basename globs (comma-separated) to
// the engine's recursive copy walker.
const downloadBtn       = document.getElementById("download-btn");
const downloadDialog    = document.getElementById("download-dialog");
const downloadStatus    = document.getElementById("download-status");
const downloadTargetLbl = document.getElementById("download-target");
const downloadCloseX    = downloadDialog && downloadDialog.querySelector(".dlg-x");

// Per-group filter components for the download dialog — one
// createExcludeFilter() instance per .dl-group (FTP, HTTP). Cached
// against the group element via a WeakMap so submitDownloadGroup can
// pull the right one back out on submit.
const downloadGroupFilters = new WeakMap();
downloadDialog && downloadDialog.querySelectorAll(".dl-group").forEach(grp => {
  const exRow = grp.querySelector(".excludes-row");
  if (exRow) downloadGroupFilters.set(grp, createExcludeFilter(exRow));
});

function openDownloadDialog() {
  const t = activeTab(state.activePane || "left");
  if (!t || !t.cwd) { showInfo("download: no active tab"); return; }
  if (t.cwd.scheme !== "file") {
    showInfo("Download is local only, switch tabs");
    return;
  }
  downloadTargetLbl.textContent = t.cwd.path || "/";
  downloadStatus.textContent = "";
  // Reset every group: URL clear, mirror off, excludes-row hidden,
  // filter widget re-initialized (which rebuilds custom-group
  // checkboxes from the latest Settings).
  downloadDialog.querySelectorAll(".dl-group .dl-url").forEach(el => el.value = "");
  downloadDialog.querySelectorAll(".dl-group .dl-mirror").forEach(el => { el.checked = false; });
  downloadDialog.querySelectorAll(".dl-group .excludes-row").forEach(el => el.classList.remove("on"));
  downloadDialog.querySelectorAll(".dl-group").forEach(grp => {
    const f = downloadGroupFilters.get(grp);
    if (f) f.reset([]);
  });
  downloadDialog.showModal();
  // Focus the first enabled input (FTP).
  const first = downloadDialog.querySelector(".dl-group:not(.disabled) .dl-url");
  if (first) setTimeout(() => first.focus(), 0);
}

// Wire each enabled group: mirror checkbox reveals/hides the excludes
// row; pressing Enter on the URL input or clicking the go button calls
// submitDownloadGroup with the group's DOM. Idempotent — runs once on
// load since the dialog is already in the DOM.
downloadDialog && downloadDialog.querySelectorAll(".dl-group:not(.disabled)").forEach(grp => {
  const urlInput = grp.querySelector(".dl-url");
  const mirror   = grp.querySelector(".dl-mirror");
  const exRow    = grp.querySelector(".excludes-row");
  const goBtn    = grp.querySelector(".go-btn");
  if (mirror && exRow) {
    mirror.addEventListener("change", () => {
      exRow.classList.toggle("on", mirror.checked);
    });
  }
  if (goBtn) goBtn.addEventListener("click", () => submitDownloadGroup(grp));
  if (urlInput) urlInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); submitDownloadGroup(grp); }
  });
});

async function submitDownloadGroup(grp) {
  const url = grp.querySelector(".dl-url").value.trim();
  if (!url) { downloadStatus.textContent = "URL required"; return; }
  const t = activeTab(state.activePane || "left");
  if (!t || !t.cwd) { downloadStatus.textContent = "no active tab"; return; }
  if (t.cwd.scheme !== "file") {
    downloadStatus.textContent = "target must be a local folder";
    return;
  }
  const mirror = !!(grp.querySelector(".dl-mirror") && grp.querySelector(".dl-mirror").checked);
  // Filters only apply in mirror mode (single-file URL has nothing
  // to walk through). The shared filter component handles the
  // checkbox expansion + custom-text parsing internally.
  let excludes = [];
  if (mirror) {
    const f = downloadGroupFilters.get(grp);
    if (f) excludes = f.collect();
  }
  const goBtn = grp.querySelector(".go-btn");
  if (goBtn) goBtn.disabled = true;
  downloadStatus.textContent = "Starting…";
  try {
    await callUnary("DownloadUrl", {
      url,
      destFolder: { scheme: t.cwd.scheme, path: t.cwd.path, instanceId: t.cwd.instanceId || "" },
      mirror,
      excludes,
    });
    downloadDialog.close();
  } catch (e) {
    downloadStatus.textContent = e.message;
  } finally {
    if (goBtn) goBtn.disabled = false;
  }
}

if (downloadBtn)       downloadBtn.addEventListener("click", openDownloadDialog);
if (downloadCloseX)    downloadCloseX.addEventListener("click", () => downloadDialog.close());

// --- quick-viewer (Ctrl+Q) ------------------------------------------------
// Full-pane overlay covering the OTHER pane's tabs through the bottom of
// the file list. Reads up to ~4 MiB of the file at the cursor via the
// daemon's ReadFile RPC and renders it as monospaced text. Pressing
// Ctrl+Q again toggles it back off. Per-pane state so each pane can have
// its own viewer in flight simultaneously.
const quickViewerOpen = { left: false, right: false };
const quickViewerPath = { left: null, right: null };

function otherPane(paneId) { return paneId === "left" ? "right" : "left"; }

async function toggleQuickViewer(sourcePaneId) {
  const dest = otherPane(sourcePaneId);
  // Already open in the destination → close it. Symmetric toggle: the
  // user thinks of Ctrl+Q as "preview / unpreview" regardless of which
  // pane was actively focused when they pressed it.
  if (quickViewerOpen[dest]) {
    closeQuickViewer(dest);
    return;
  }
  const e = entries[sourcePaneId] && entries[sourcePaneId][cursorIndex(sourcePaneId)];
  if (!e || e.__parent || e.isDir || !e.path) return;
  // Remote files: cap at 1 MiB so a Ctrl+Q on a 4 GB ISO doesn't pull the
  // whole thing over the wire just to render the first kilobyte. Local
  // files have free random-access reads, so no cap there.
  if (e.path.scheme && e.path.scheme !== "file") {
    const sz = parseInt(e.size || "0", 10);
    if (sz > 1024 * 1024) {
      showInfo(`size too big for quick view: ${humanSize(sz)} (limit 1 MiB on remote files)`);
      return;
    }
  }
  openQuickViewer(dest, e);
}

function closeQuickViewer(paneId) {
  quickViewerOpen[paneId] = false;
  quickViewerPath[paneId] = null;
  const root = document.getElementById(`quick-viewer-${paneId}`);
  if (root) root.hidden = true;
  const body = document.getElementById(`qv-body-${paneId}`);
  if (body) {
    // Aggressive cleanup: nullify <img>.src / <embed>.src so the browser
    // releases network handles and stops decoding. Then drop the children.
    body.querySelectorAll("img,embed").forEach(el => { el.src = ""; });
    body.replaceChildren();
    body.classList.remove("binary", "qv-text", "qv-md", "qv-image", "qv-pdf", "qv-info");
  }
}

// QV_KIND maps lowercase extensions to the rendering branch the
// quick-viewer should take. Anything not in this table goes through the
// text path with binary detection. SVG renders as image (browser
// handles the parse / paint); ".md" / ".markdown" go through the daemon's
// goldmark renderer for safe HTML output.
const QV_KIND = {
  ".png":  "image", ".jpg": "image", ".jpeg": "image", ".gif": "image",
  ".webp": "image", ".bmp": "image", ".ico":  "image", ".avif": "image",
  ".svg":  "image",
  ".pdf":  "pdf",
  ".md":   "markdown", ".markdown": "markdown",
};

function quickViewerKind(name) {
  const n = (name || "").toLowerCase();
  for (let i = 0; i < n.length; i++) {
    if (n[i] !== ".") continue;
    const ext = n.slice(i);
    if (QV_KIND[ext]) return QV_KIND[ext];
  }
  return "text";
}

// filesURL builds the streaming URL the daemon's /files handler serves
// from. URL-encodes both query params so paths with spaces / unicode /
// "!" survive intact.
function filesURL(vpath) {
  const s = encodeURIComponent(vpath.scheme || "");
  const p = encodeURIComponent(vpath.path || "");
  return `/files?scheme=${s}&path=${p}`;
}

async function openQuickViewer(paneId, entry) {
  quickViewerOpen[paneId] = true;
  quickViewerPath[paneId] = entry.path;
  const root  = document.getElementById(`quick-viewer-${paneId}`);
  const title = document.getElementById(`qv-title-${paneId}`);
  const meta  = document.getElementById(`qv-meta-${paneId}`);
  const body  = document.getElementById(`qv-body-${paneId}`);
  if (!root || !title || !meta || !body) return;
  title.textContent = formatCwdPath(entry.path);
  title.title = title.textContent;
  meta.textContent = "loading…";
  body.replaceChildren();
  body.classList.remove("binary", "qv-text", "qv-md", "qv-image", "qv-pdf", "qv-info");
  root.hidden = false;

  const kind = quickViewerKind(entry.name);

  // Image: <img> with the streaming URL. The browser decodes
  // progressively; we let it pick its own intrinsic size and rely on
  // CSS to fit it inside the body. object-fit:contain keeps aspect ratio.
  if (kind === "image") {
    body.classList.add("qv-image");
    const img = document.createElement("img");
    img.alt = entry.name || "";
    img.onload = () => {
      if (!quickViewerOpen[paneId] || quickViewerPath[paneId] !== entry.path) return;
      meta.textContent = `${img.naturalWidth}×${img.naturalHeight}`;
    };
    img.onerror = () => {
      if (!quickViewerOpen[paneId] || quickViewerPath[paneId] !== entry.path) return;
      meta.textContent = "load failed";
    };
    img.src = filesURL(entry.path);
    body.appendChild(img);
    return;
  }

  // PDF: <embed> dispatches to the browser's built-in viewer (Chrome /
  // Firefox / Edge all ship one). Range requests handle multi-page seek
  // when the underlying VFS provider returns a seekable reader.
  if (kind === "pdf") {
    body.classList.add("qv-pdf");
    const emb = document.createElement("embed");
    emb.type = "application/pdf";
    emb.src = filesURL(entry.path);
    body.appendChild(emb);
    meta.textContent = "PDF";
    return;
  }

  // Markdown: daemon-side goldmark render. Output is safe by default
  // (HTML escape on; <script> appears literal). We assign innerHTML to
  // a styled wrapper so headings / code / lists pick up qv-md CSS.
  if (kind === "markdown") {
    body.classList.add("qv-md");
    try {
      const res = await callUnary("RenderMarkdown", { path: entry.path });
      if (!quickViewerOpen[paneId] || quickViewerPath[paneId] !== entry.path) return;
      const wrap = document.createElement("div");
      wrap.className = "qv-md-inner";
      wrap.innerHTML = res.html || "";
      body.appendChild(wrap);
      const totalSize = parseInt(res.size || "0", 10);
      meta.textContent = res.truncated ? `${humanSize(totalSize)} — truncated` : humanSize(totalSize);
    } catch (err) {
      body.classList.add("binary");
      body.textContent = "RenderMarkdown error: " + err.message;
      meta.textContent = "";
    }
    return;
  }

  // Text fallback: existing ReadFile path with binary detection.
  body.classList.add("qv-text");
  const pre = document.createElement("pre");
  pre.className = "qv-pre";
  body.appendChild(pre);
  try {
    const res = await callUnary("ReadFile", { path: entry.path });
    if (!quickViewerOpen[paneId] || quickViewerPath[paneId] !== entry.path) return;
    const bytes = b64ToBytes(res.content || "");
    const totalSize = parseInt(res.size || "0", 10);
    if (looksBinary(bytes)) {
      // Hand off to the binary-info card. Inspect parses ELF / PE /
      // Mach-O / known archive + image magic on the daemon side and
      // returns a file(1)-style summary plus key/value details.
      body.classList.remove("qv-text");
      body.removeChild(pre);
      await renderBinaryInfo(paneId, entry, body, meta, totalSize);
      return;
    }
    let text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    pre.textContent = text;
    // Force the body back to (0,0) — long files (200 KB / 2k+ lines) plus
    // the browser's scroll-anchoring heuristic occasionally land us
    // partway through the content. We disable anchoring via CSS and
    // pin scroll explicitly here so the user always sees the top.
    body.scrollTop = 0;
    body.scrollLeft = 0;
    meta.textContent = res.truncated
      ? `${humanSize(bytes.length)} of ${humanSize(totalSize)} — truncated`
      : `${humanSize(totalSize || bytes.length)}`;
  } catch (err) {
    body.classList.add("binary");
    pre.textContent = "ReadFile error: " + err.message;
    meta.textContent = "";
  }
}

// renderBinaryInfo populates the quick-viewer body with a file(1)-style
// info card produced by the daemon's Inspect RPC. The summary line
// comes first (large), followed by a key/value list when the format
// was recognized in detail (ELF arch, PE subsystem, image dimensions,
// etc.). For unrecognized binaries the daemon still sends a useful
// "Size:" + "First bytes:" detail block.
async function renderBinaryInfo(paneId, entry, body, meta, fallbackSize) {
  body.classList.add("qv-info");
  const card = document.createElement("div");
  card.className = "qv-info-card";
  const sumEl = document.createElement("div");
  sumEl.className = "qv-info-summary";
  sumEl.textContent = "inspecting…";
  card.appendChild(sumEl);
  const detEl = document.createElement("pre");
  detEl.className = "qv-info-details";
  card.appendChild(detEl);
  body.appendChild(card);
  try {
    const res = await callUnary("Inspect", { path: entry.path });
    if (!quickViewerOpen[paneId] || quickViewerPath[paneId] !== entry.path) return;
    sumEl.textContent = res.summary || "binary file";
    detEl.textContent = (res.details || []).join("\n");
    const sz = parseInt(res.size || "0", 10) || fallbackSize;
    meta.textContent = humanSize(sz);
  } catch (err) {
    sumEl.textContent = "binary file";
    detEl.textContent = "Inspect error: " + err.message;
    meta.textContent = humanSize(fallbackSize);
  }
}

// b64ToBytes decodes a Connect/JSON `bytes` field. The wire format is
// base64; atob → Uint8Array preserves byte values exactly so binary
// detection works.
function b64ToBytes(b64) {
  if (!b64) return new Uint8Array();
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// looksBinary heuristic: a NUL byte in the first 8 KiB strongly implies
// non-text. UTF-8 / ASCII / UTF-16 (without BOM) text never contains
// stray NULs, while compiled binaries / images / archives almost always
// do near the head. Cheap and accurate enough for the quick-viewer.
function looksBinary(bytes) {
  const n = Math.min(bytes.length, 8192);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

// Wire up the close buttons.
for (const paneId of ["left", "right"]) {
  const btn = document.getElementById(`qv-close-${paneId}`);
  if (btn) btn.addEventListener("click", () => closeQuickViewer(paneId));
}

// maybeRefreshQuickViewer is called after every cursor change in
// `sourcePaneId` (renderCursorOnly hooks here). When the OTHER pane has
// a quick-viewer open, it follows the source pane's cursor by re-reading
// the new file. Skipping non-files keeps the previously-loaded preview
// visible while the user steps past folders / parent rows.
function maybeRefreshQuickViewer(sourcePaneId) {
  const dest = otherPane(sourcePaneId);
  if (!quickViewerOpen[dest]) return;
  const list = entries[sourcePaneId];
  if (!list || !list.length) return;
  const e = list[cursorIndex(sourcePaneId)];
  if (!e || e.__parent || e.isDir || !e.path) return;
  if (samePath(quickViewerPath[dest], e.path)) return;
  openQuickViewer(dest, e);
}

function samePath(a, b) {
  if (!a || !b) return false;
  return (a.scheme || "") === (b.scheme || "") && (a.path || "") === (b.path || "");
}

// If the daemon broadcasts a notes change while the dialog is open
// (another renderer edited concurrently), pull the new value into the
// textarea — but only if the user isn't actively typing (avoid stomping
// in-flight edits). The save round-trip echoes our own change back; we
// dedupe on notesLastSent to swallow it.
function syncNotesFromState() {
  if (!notesDialog || !notesDialog.open) return;
  if (notesTextarea.value === state.notes) return;
  if (document.activeElement === notesTextarea) return;
  notesTextarea.value = state.notes || "";
  notesLastSent = notesTextarea.value;
}

// --- search session state -----------------------------------------------
// Per-pane flag tracking whether the user has explicitly triggered a
// search in this renderer session (Enter / Go button). Persisted state
// can have showSearchBar=true with a query left over from the previous
// session — without this flag, attaching to the daemon would auto-fire a
// SearchEntries walk and pop the "Searching for…" modal before the user
// has done anything.
const searchInitiated = { left: false, right: false };

// --- pane overlay (blocking progress) ------------------------------------
// Shown over a pane's body while a long-running RPC (currently just the
// recursive Search walk) is in flight, with a Cancel button that aborts
// the underlying fetch — the daemon honors ctx cancellation and stops.
const overlayCtrl = { left: null, right: null };
function showPaneOverlay(paneId, message) {
  const ov   = document.getElementById(`overlay-${paneId}`);
  const txt  = document.getElementById(`overlay-text-${paneId}`);
  const btn  = document.getElementById(`overlay-cancel-${paneId}`);
  // Each caller gets its own AbortController and an entry in overlayCtrl
  // we use only as a "who currently owns the overlay" tag. We do NOT
  // abort the previous controller — concurrent reloadPane invocations
  // (e.g. an auto-remount + state-mutation race) must keep their own
  // fetches alive; aborting one mid-OAuth-refresh manifests as a
  // "context canceled" 500 from the plugin.
  const c = new AbortController();
  overlayCtrl[paneId] = c;
  if (txt) txt.textContent = message || "Working…";
  if (btn) btn.onclick = () => c.abort();
  if (ov)  ov.hidden = false;
  return c;
}
// hidePaneOverlay closes the overlay only if `ownCtrl` is still the
// active controller for paneId. This guards against the racy case
// where two reloadPane calls overlap: the outer one's `finally` would
// otherwise hide the inner one's overlay while its ListDir is still
// pending. Pass null to force-hide unconditionally (used by the
// global keydown Esc handler etc.).
function hidePaneOverlay(paneId, ownCtrl) {
  if (ownCtrl != null && overlayCtrl[paneId] !== ownCtrl) {
    // A newer reloadPane took over the overlay; don't trample it.
    return;
  }
  const ov = document.getElementById(`overlay-${paneId}`);
  if (ov) ov.hidden = true;
  overlayCtrl[paneId] = null;
}

// --- type-to-search -------------------------------------------------------
// Per-pane prefix buffer driven by printable keypresses; the cursor jumps
// to the first non-parent entry whose name starts with the buffer
// (case-insensitive). The buffer resets after typeSearchIdleMs of idle so
// the user can start a new query without an explicit clear.
const typeSearch = {
  left:  { buf: "", timer: 0 },
  right: { buf: "", timer: 0 },
};
const typeSearchIdleMs = 700;
function typeSearchKey(paneId, ch) {
  const st = typeSearch[paneId];
  st.buf += ch.toLowerCase();
  clearTimeout(st.timer);
  st.timer = setTimeout(() => { st.buf = ""; }, typeSearchIdleMs);
  const list = entries[paneId] || [];
  const hit = list.find(e => !e.__parent && (e.name || "").toLowerCase().startsWith(st.buf));
  if (hit) setCursor(paneId, hit.name);
}

// --- keybindings ----------------------------------------------------------
// Capture-phase listener so we see events before any bubble-phase handlers,
// and so nothing else on the page gets them when capture is on.
// When capture is on we always call preventDefault + stopPropagation. The
// browser still intercepts a handful of chrome-level shortcuts (Ctrl+T,
// Ctrl+W, Ctrl+Tab, etc.) before this fires — those can't be suppressed
// from a page context; install as a PWA/app window for full control.
document.addEventListener("keydown", (ev) => {
  if (!captureKeysOn) return;
  // If any modal dialog is open, hands off entirely — native <dialog>
  // handles Esc (cancel event → close) and inputs inside the dialog
  // handle typing / Enter. Without this guard, the commander keymap's
  // unconditional preventDefault() below would swallow Esc and break
  // dialog dismissal for every prompt.
  if (document.querySelector("dialog[open]")) return;
  const tgt = ev.target;
  const isInput = tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA";
  if (isInput) {
    // Ordinary input fields (filter / search / rename prompts) keep
    // their native behavior.
    if (!tgt.closest(".term-wrap")) return;
    // Target IS the terminal's hidden textarea. If the active pane's
    // tab is also a terminal, the user is driving the shell — hands
    // off. Otherwise the user's intent is a commander op on the
    // active (file) pane, so steal focus away from the terminal and
    // let the keymap below handle the event.
    const at = activeTab(activePane);
    if (at && at.kind === "TAB_KIND_TERMINAL") return;
    try { tgt.blur(); } catch {}
  }

  ev.preventDefault();
  ev.stopPropagation();

  // Esc cancels any active pane overlay (Search walk, bulk-compute,
  // …). Checked before the rest of the keymap so it always wins
  // when a long-running op is in progress.
  if (ev.key === "Escape") {
    let any = false;
    for (const pane of ["left", "right"]) {
      const c = overlayCtrl[pane];
      if (c) { c.abort(); any = true; }
    }
    if (any) return;
  }

  const ctrlOnly  = ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.altKey;
  const ctrlShift = ev.ctrlKey && !ev.metaKey &&  ev.shiftKey && !ev.altKey;
  const k = (ev.key || "").toLowerCase();
  if (ctrlOnly && k === "t") { newTab(); return; }
  if (ctrlOnly && k === "w") { closeTab(); return; }
  // File-list clipboard shortcuts: same effect as the toolbar
  // Cut / Copy / Paste buttons and the row context-menu entries.
  // Ctrl+A selects every non-parent row in the active pane.
  if (ctrlOnly && k === "a") {
    const names = (entries[activePane] || [])
      .filter(e => !e.__parent)
      .map(e => e.name);
    setSelection(activePane, names);
    return;
  }
  if (ctrlOnly && k === "c") { doClipboard(activePane, "MODE_COPY"); return; }
  if (ctrlOnly && k === "x") { doClipboard(activePane, "MODE_CUT");  return; }
  if (ctrlOnly && k === "v") { doPaste(activePane);                   return; }
  // Ctrl+Shift+T — open a local shell tab in the active pane. Most
  // browsers reserve Ctrl+Shift+T for "reopen closed tab" at the
  // chrome level and we can't suppress it from a page context; users
  // who want the shortcut should run commander as a PWA / app window.
  if (ctrlShift && k === "t") {
    callUnary("OpenLocalTerminalTab", { paneId: activePane, cols: 80, rows: 24 })
      .catch(e => showInfo(e.message));
    return;
  }

  // Alt+Arrow for browser-style nav.
  if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
    if (ev.key === "ArrowLeft")  { ev.preventDefault(); navBack(activePane);    return; }
    if (ev.key === "ArrowRight") { ev.preventDefault(); navForward(activePane); return; }
    if (ev.key === "ArrowUp")    { ev.preventDefault(); ascend(activePane);     return; }
  }

  // Ctrl+Arrow Left/Right — open the cursor folder in the addressed pane.
  // The arrow direction picks the destination pane (left arrow = left pane,
  // right arrow = right pane), which mirrors Total Commander's "send to
  // adjacent pane" gesture and is direction-stable regardless of which
  // pane currently has focus. Files are skipped — folders only.
  if (ctrlOnly && (ev.key === "ArrowLeft" || ev.key === "ArrowRight")) {
    const e = entries[activePane] && entries[activePane][cursorIndex(activePane)];
    if (e && e.isDir && !e.__parent && e.path) {
      const dest = ev.key === "ArrowLeft" ? "left" : "right";
      callUnary("OpenTab", { paneId: dest, cwd: e.path })
        .catch(err => showInfo(err.message));
    }
    return;
  }

  // Ctrl+Q — toggle the quick-viewer overlay in the OTHER pane on the
  // file at the cursor. Same key flips it back off. Folders ignored.
  if (ctrlOnly && k === "q") {
    toggleQuickViewer(activePane);
    return;
  }

  // Alt+Shift+Enter — bulk-compute size for every folder in the
  // active pane's listing (matches Total Commander). Sequential so
  // remote backends (sftp, gdrive) don't get hammered; cancellable
  // via the pane overlay's Cancel button.
  if (ev.altKey && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && ev.key === "Enter") {
    ev.preventDefault();
    computeAllDirSizes(activePane);
    return;
  }

  // Type-to-search (Norton Commander–style): a single printable key with
  // no modifier extends the active pane's type-search buffer and jumps the
  // cursor to the first matching entry. Skip space (reserved for compute-
  // size) and any non-file tab.
  if (
    ev.key.length === 1 &&
    ev.key !== " " &&
    !ev.ctrlKey && !ev.altKey && !ev.metaKey
  ) {
    const at = activeTab(activePane);
    if (at && at.kind !== "TAB_KIND_TERMINAL") {
      typeSearchKey(activePane, ev.key);
      return;
    }
  }

  switch (ev.key) {
    case "Tab":
      setActivePane(activePane === "left" ? "right" : "left");
      break;
    case "Enter":       descend(activePane); break;
    case "Backspace":   ascend(activePane); break;
    case "F1":          showProperties(activePane); break;
    case "F2":          renameSel(); break;
    case "F3":          viewFile(activePane); break;
    case "F4":          editFile(activePane); break;
    case "F5":          fileOp("copy"); break;
    case "F6":          fileOp("move"); break;
    case "F7":          mkdirPrompt(activePane); break;
    case "F8":
    case "Delete":      fileOp("delete"); break;
    case "F9":          showOpsQueue(); break;
    case "F10":         openSyncPairingsManager(); break;
    case " ":
      computeDirSize(entries[activePane][cursorIndex(activePane)]);
      break;
    case "ArrowDown":    moveCursor(activePane,  1); break;
    case "ArrowUp":      moveCursor(activePane, -1); break;
    case "PageDown":     moveCursor(activePane, 10); break;
    case "PageUp":       moveCursor(activePane,-10); break;
    case "Home":
      if (entries[activePane].length) setCursor(activePane, entries[activePane][0].name);
      break;
    case "End":
      if (entries[activePane].length) setCursor(activePane, entries[activePane][entries[activePane].length-1].name);
      break;
  }
}, true);

// --- bootstrap ------------------------------------------------------------
let snapshotDone;
const snapshotReady = new Promise(res => { snapshotDone = res; });

async function bootstrap() {
  await loadIconSprite();
  await loadColumns();
  renderColumnHeader("left");
  renderColumnHeader("right");
  await fetchDaemonAddr();
  wireStatusDot();
  // Prime the daemon OS / home cache so toolbar renders that depend on
  // platform (the Windows "list drives" button) get the right value on
  // first paint instead of after a refresh. Best-effort.
  await userHomePath();

  attachLoop();

  // After the initial snapshot, open defaults only if the shared workspace
  // has no tabs yet.
  await snapshotReady;
  applyTheme();
  renderStash();
  refreshOpsQButton();
  for (const pid of ["left", "right"]) {
    syncPaneToolbar(pid);
    syncFilterRow(pid);
    syncNavButtons(pid);
  }
  for (const paneId of ["left", "right"]) {
    if ((state.panes[paneId]?.tabs || []).length === 0) {
      try {
        await callUnary("OpenTab", { paneId, cwd: { scheme: "file", path: "/" } });
      } catch (e) { /* harmless if it raced another renderer */ }
    }
  }
  // Deep links from external launchers (commander-tray's "Sync Jobs"
  // menu opens commander-web with #sync-jobs). Honor the hash once
  // the workspace is settled so the dialog stacks over a real UI.
  if (window.location.hash === "#sync-jobs"
      && typeof openSyncPairingsManager === "function") {
    openSyncPairingsManager();
  }
}

function wireStatusDot() {
  const dot = document.getElementById("status-dot");
  if (!dot) return;
  dot.style.cursor = "pointer";
  dot.addEventListener("click", async () => {
    if (dot.dataset.state === "connected") return;
    const next = await promptName("Daemon address (host:port)", currentDaemonAddr || "127.0.0.1:50000");
    if (!next) return;
    try {
      await setDaemonAddr(next);
      setConnectionStatus("disconnected", `Connecting to ${currentDaemonAddr}…`);
      attachLoop();
    } catch (e) {
      showInfo(`Failed to set daemon: ${e.message}`);
    }
  });
}

let attaching = false;
function attachLoop() {
  if (attaching) return;
  attaching = true;
  (async () => {
    try {
      for await (const ev of streamCall("Attach", { rendererName: "web", rendererVersion: "0.1.0" })) {
        applyEvent(ev);
        if (ev.delta) {
          for (const m of ev.delta.mutations || []) {
            if (m.replaceAll) {
              reloadPane("left");
              reloadPane("right");
              setConnectionStatus("connected", `Connected to ${currentDaemonAddr}`);
              snapshotDone();
              // Pre-load the extension→plugin map so Enter on a .zip
              // (or future archive types) can mount without an extra
              // RPC roundtrip on the hot path.
              loadPluginActivators();
            }
            if (m.paneTabAdded) {
              syncPaneToolbar(m.paneTabAdded.paneId);
              syncFilterRow(m.paneTabAdded.paneId);
              // Skip reloadPane here: the daemon emits paneActiveTabChanged
              // in the same delta when a tab is added (AddTab always makes
              // the new tab active). That handler will reload against the
              // *new* tab. Reloading here would race-fetch the OLD tab's
              // listing (often a search-result walk) and stomp the result
              // onto the new tab — visible as "the previous search list
              // shows up in the new tab".
            }
            if (m.paneTabRemoved) {
              // Re-render so the tab bar drops the removed tab. Without
              // this, the daemon-side state is correct but the DOM still
              // shows the dead tab — most visible when a terminal session
              // exits (the daemon swaps in a fresh home tab and then
              // closes the dead terminal, but the tab strip never updates).
              syncPaneToolbar(m.paneTabRemoved.paneId);
              render();
            }
            if (m.paneTabCwdChanged) {
              // Cwd may have crossed a scheme boundary (e.g. zip↔file)
              // — refresh the toolbar so the read-only flag flips
              // before the listing arrives.
              syncPaneToolbar(m.paneTabCwdChanged.paneId);
              reloadPane(m.paneTabCwdChanged.paneId);
            }
            if (m.paneActiveTabChanged) {
              renderColumnHeader(m.paneActiveTabChanged.paneId);
              // Active tab change can also flip the read-only toolbar
              // (different tab, possibly different scheme).
              syncPaneToolbar(m.paneActiveTabChanged.paneId);
              // Restore from per-tab cache if we have a snapshot for the
              // newly-active tab; otherwise fall through to a normal reload.
              // This keeps tab-switching instant and stops a search-active
              // tab from re-running its walk just because the user clicked
              // back into it.
              if (!restorePaneFromCache(m.paneActiveTabChanged.paneId)) {
                reloadPane(m.paneActiveTabChanged.paneId);
              }
            }
            if (m.paneTabSortChanged) {
              // Re-sort without re-fetching.
              sortEntries(m.paneTabSortChanged.paneId);
              renderColumnHeader(m.paneTabSortChanged.paneId);
              render();
            }
            if (m.paneTabCursorChanged)    renderCursorOnly(m.paneTabCursorChanged.paneId);
            if (m.paneTabSelectionChanged) renderSelectionOnly(m.paneTabSelectionChanged.paneId);
            if (m.paneTabPinnedChanged) render();
            if (m.paneTabsReordered) render();
            if (m.activePaneChanged) renderActivePaneOnly();
            if (m.paneTabShowHiddenFilesChanged) {
              syncPaneToolbar(m.paneTabShowHiddenFilesChanged.paneId);
              reloadPane(m.paneTabShowHiddenFilesChanged.paneId);
            }
            if (m.paneTabShowFilterBarChanged) {
              syncPaneToolbar(m.paneTabShowFilterBarChanged.paneId);
              syncFilterRow(m.paneTabShowFilterBarChanged.paneId);
              reloadPane(m.paneTabShowFilterBarChanged.paneId);
            }
            if (m.paneTabShowSearchBarChanged) {
              syncPaneToolbar(m.paneTabShowSearchBarChanged.paneId);
              syncFilterRow(m.paneTabShowSearchBarChanged.paneId);
              reloadPane(m.paneTabShowSearchBarChanged.paneId);
            }
            if (m.paneTabFilterChanged) {
              syncFilterRow(m.paneTabFilterChanged.paneId);
              reloadPane(m.paneTabFilterChanged.paneId);
            }
            if (m.paneTabSearchChanged) {
              syncFilterRow(m.paneTabSearchChanged.paneId);
              reloadPane(m.paneTabSearchChanged.paneId);
            }
            if (m.paneTabSearchCaseSensitiveChanged) {
              syncFilterRow(m.paneTabSearchCaseSensitiveChanged.paneId);
              reloadPane(m.paneTabSearchCaseSensitiveChanged.paneId);
            }
            if (m.paneTabTitleChanged) render();
            if (m.clipboardChanged) {
              syncPaneToolbar("left");
              syncPaneToolbar("right");
            }
            if (m.stashChanged) renderStash();
            if (m.replaceAll)     renderStash();
            if (m.themeChanged) applyTheme();
            if (m.notesChanged && typeof syncNotesFromState === "function") syncNotesFromState();
            if (m.paneActiveTabChanged) {
              syncPaneToolbar(m.paneActiveTabChanged.paneId);
              syncFilterRow(m.paneActiveTabChanged.paneId);
              syncNavButtons(m.paneActiveTabChanged.paneId);
            }
            if (m.paneTabCwdChanged) syncNavButtons(m.paneTabCwdChanged.paneId);
            if (m.paneTabHistoryChanged) syncNavButtons(m.paneTabHistoryChanged.paneId);
            if (m.bookmarkAdded || m.bookmarkRemoved) render();
          }
        }
      }
    } catch (e) {
      setConnectionStatus("disconnected", `stream: ${e.message} (${currentDaemonAddr})`);
    } finally {
      attaching = false;
    }
  })();
}

// --- Folder-sync pairings --------------------------------------------------
// Right-click on a folder → "sync to other pane…" opens the pairing
// dialog pre-filled with the clicked folder as one side and the other
// pane's cwd as the other. The pairing then persists in state.json and
// surfaces in the Sync Pairings Manager (Settings → Manage…).

const syncPairingDialog = document.getElementById("sync-pairing-dialog");
const syncPairingForm   = document.getElementById("sync-pairing-form");
const syncPairingsDialog = document.getElementById("sync-pairings-dialog");

// Exclude-filter component — shares the same reusable widget as the
// op-confirm dialog. .reset() / .collect() are called from open / save.
const syncPairingFilter = createExcludeFilter(document.getElementById("sync-pairing-filter"));

// State for the in-flight Add/Edit dialog: keeps the locked source /
// dest paths and (when editing) the pairing id we're updating.
const syncPairingDraft = {
  id: "",
  sourcePath: null,
  destPath: null,
};

function syncPairingsDialogOpen() {
  return syncPairingsDialog && syncPairingsDialog.open;
}

// otherPaneId returns the opposite pane id ("left" → "right").
function otherPaneId(paneId) { return paneId === "left" ? "right" : "left"; }

// openSyncPairingDialog: the right-clicked folder is the SOURCE; the
// other pane's cwd is the DESTINATION. Direction is implicit ("Folder
// Sync" mirrors source → dest, one-way) so the dialog is just two
// read-only paths plus an interval.
function openSyncPairingDialog(paneId, entry) {
  if (!entry || !entry.isDir) return;
  const otherTab = activeTab(otherPaneId(paneId));
  if (!otherTab || !otherTab.cwd) {
    showInfo("Open a folder in the other pane to pair with.");
    return;
  }
  syncPairingDraft.id = "";
  syncPairingDraft.sourcePath = entry.path;
  syncPairingDraft.destPath = otherTab.cwd;

  document.getElementById("sync-pairing-title").textContent = "Sync Job";
  // Default job name = clicked folder's basename. User can edit
  // before saving. Drives the log filename (sanitized) and the
  // (sync: …) tag in the Ops Q.
  document.getElementById("sync-pairing-name").value = entry.name || "";
  document.getElementById("sync-pairing-source").textContent = formatCwdPath(entry.path) || (entry.path && entry.path.path) || "—";
  document.getElementById("sync-pairing-source").title = formatCwdPath(entry.path) || "";
  document.getElementById("sync-pairing-dest").textContent = formatCwdPath(otherTab.cwd) || (otherTab.cwd && otherTab.cwd.path) || "—";
  document.getElementById("sync-pairing-dest").title = formatCwdPath(otherTab.cwd) || "";
  document.getElementById("sync-pairing-interval").value = "0";
  syncPairingFilter.reset([]);
  syncPairingDialog.showModal();
}

function openSyncPairingDialogForEdit(pairing) {
  if (!pairing) return;
  syncPairingDraft.id = pairing.id;
  syncPairingDraft.sourcePath = pairing.sourcePath;
  syncPairingDraft.destPath = pairing.destPath;
  document.getElementById("sync-pairing-title").textContent = "Sync Job";
  document.getElementById("sync-pairing-name").value = pairing.name || "";
  document.getElementById("sync-pairing-source").textContent = pairing.sourceDisplay || (pairing.sourcePath && pairing.sourcePath.path) || "—";
  document.getElementById("sync-pairing-dest").textContent = pairing.destDisplay || (pairing.destPath && pairing.destPath.path) || "—";
  document.getElementById("sync-pairing-interval").value = String(pairing.intervalMinutes || 0);
  syncPairingFilter.reset(pairing.excludes || []);
  syncPairingDialog.showModal();
}

syncPairingForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const payload = {
    id: syncPairingDraft.id || "",
    name: document.getElementById("sync-pairing-name").value.trim(),
    sourcePath: syncPairingDraft.sourcePath,
    destPath: syncPairingDraft.destPath,
    intervalMinutes: parseInt(document.getElementById("sync-pairing-interval").value || "0", 10) || 0,
    excludes: syncPairingFilter.collect(),
  };
  // Existing pairings preserve their disabled state through the edit
  // form (the form itself no longer surfaces the toggle — that lives
  // on each manager-list card now).
  if (syncPairingDraft.id) {
    const cur = (state.syncPairings || []).find((p) => p.id === syncPairingDraft.id);
    if (cur) payload.disabled = !!cur.disabled;
  }
  try {
    if (payload.id) await callUnary("UpdateSyncPairing", { pairing: payload });
    else await callUnary("AddSyncPairing", { pairing: payload });
    syncPairingDialog.close();
  } catch (e) { showInfo(e.message); }
});

syncPairingDialog.querySelector(".dlg-x").onclick = () => syncPairingDialog.close();

// --- Manager ---
// Each pairing is rendered as a self-contained "card" — details on the
// left, action icons on the right. There's no list/form split anymore;
// the user sees every pairing at once.

function renderSyncPairingsManager() {
  const recordsEl = document.getElementById("sync-pairings-records");
  if (!recordsEl) return;
  const pairings = (state.syncPairings || []).slice();
  if (pairings.length === 0) {
    recordsEl.innerHTML = `<div class="sp-empty">none</div>`;
    return;
  }
  recordsEl.innerHTML = "";
  for (const sel of pairings) {
    recordsEl.appendChild(buildSyncPairingCard(sel));
  }
}

function buildSyncPairingCard(sel) {
  const card = document.createElement("div");
  card.className = "sp-card";
  // Details column.
  const details = document.createElement("div");
  details.className = "sp-details";
  const intervalText = sel.disabled
    ? (sel.intervalMinutes > 0 ? `every ${sel.intervalMinutes} min (disabled)` : "manual only (disabled)")
    : (sel.intervalMinutes > 0 ? `every ${sel.intervalMinutes} min` : "manual only");
  const lastRunText = sel.lastRunAt ? new Date(sel.lastRunAt).toLocaleString() : "—";
  const statusCls =
    sel.lastRunStatus === "ok" ? "ok" :
    sel.lastRunStatus === "running" ? "running" :
    (sel.lastRunStatus && sel.lastRunStatus.startsWith("failed")) ? "failed" : "";
  const rows = [
    ["Source",      sel.sourceDisplay || (sel.sourcePath && sel.sourcePath.path) || ""],
    ["Destination", sel.destDisplay || (sel.destPath && sel.destPath.path) || ""],
    ["Interval",    intervalText],
    ["Last run",    lastRunText],
    ["Status",      sel.lastRunStatus || "(none)"],
  ];
  for (const [k, v] of rows) {
    const row = document.createElement("div"); row.className = "sp-row";
    const lbl = document.createElement("span"); lbl.className = "lbl"; lbl.textContent = k;
    const val = document.createElement("span"); val.className = "val";
    val.textContent = v;
    if (k === "Status") {
      val.classList.add("sp-status");
      if (statusCls) val.classList.add(statusCls);
    }
    row.appendChild(lbl); row.appendChild(val);
    details.appendChild(row);
  }
  card.appendChild(details);
  // Action buttons (vertically stacked icon buttons on the right).
  const actions = document.createElement("div");
  actions.className = "sp-actions";
  // Phase-aware Run / Pause / Resume button — looks up the live op
  // (state.ops keyed by sel.lastRunOpId) so PAUSED ops can be
  // resumed and RUNNING ops can be paused without leaving the dialog.
  const liveOp = sel.lastRunOpId ? state.ops[sel.lastRunOpId] : null;
  const liveRunning = liveOp && liveOp.phase === "OP_PHASE_RUNNING";
  const livePaused  = liveOp && liveOp.phase === "OP_PHASE_PAUSED";
  const runBtn = document.createElement("button");
  runBtn.className = "primary icon-btn";
  if (liveRunning) {
    runBtn.title = "Pause";
    runBtn.innerHTML = `<svg class="glyph"><use href="#icon-pause"/></svg>`;
    runBtn.onclick = async () => {
      try { await callUnary("ControlOp", { opId: sel.lastRunOpId, action: "OP_CONTROL_PAUSE" }); }
      catch (e) { showInfo(e.message); }
    };
  } else if (livePaused) {
    runBtn.title = "Resume";
    runBtn.innerHTML = `<svg class="glyph"><use href="#icon-play"/></svg>`;
    runBtn.onclick = async () => {
      try { await callUnary("ControlOp", { opId: sel.lastRunOpId, action: "OP_CONTROL_RESUME" }); }
      catch (e) { showInfo(e.message); }
    };
  } else {
    runBtn.title = "Run now";
    runBtn.innerHTML = `<svg class="glyph"><use href="#icon-play"/></svg>`;
    runBtn.onclick = async () => {
      try { await callUnary("RunSyncNow", { id: sel.id }); }
      catch (e) { showInfo(e.message); }
    };
  }
  const logsBtn = document.createElement("button");
  logsBtn.className = "icon-btn";
  logsBtn.title = "Logs (open in viewer)";
  logsBtn.innerHTML = `<svg class="glyph"><use href="#icon-notes"/></svg>`;
  logsBtn.onclick = async () => {
    // Each sync run writes ~/.config/commander/logs/<id>.log on the
    // daemon side. Open it in the user's configured viewer — same
    // wiring as F3 on a file in the panes.
    try {
      const res = await callUnary("GetSyncJobLogPath", { id: sel.id });
      const path = res && res.path;
      if (!path) { showInfo("(no log path available)"); return; }
      const kv = state.settings || {};
      const viewer = kv["settings/viewer"] || "vim";
      const list = parseList(kv["settings/viewer_list"], DEFAULT_VIEWERS);
      const entry = list.find(it => it.name === viewer) || { name: viewer, terminal: viewer === "vim" };
      await callUnary("LaunchEditor", {
        path: { scheme: "file", path },
        editor: entry.name,
        runInTerminal: entry.terminal,
      });
    } catch (e) { showInfo(e.message); }
  };
  const editBtn = document.createElement("button");
  editBtn.className = "icon-btn";
  editBtn.title = "Edit";
  editBtn.innerHTML = `<svg class="glyph"><use href="#icon-edit"/></svg>`;
  editBtn.onclick = () => openSyncPairingDialogForEdit(sel);
  const rmBtn = document.createElement("button");
  rmBtn.className = "icon-btn cancel";
  rmBtn.title = "Remove";
  rmBtn.innerHTML = `<svg class="glyph"><use href="#icon-trash"/></svg>`;
  rmBtn.onclick = async () => {
    if (!(await showConfirm(`remove sync pairing "${sel.name || sel.id}"?`))) return;
    try { await callUnary("RemoveSyncPairing", { id: sel.id }); }
    catch (e) { showInfo(e.message); }
  };
  // Enabled toggle — pill switch right after the trash button.
  // Clicking flips sel.disabled via UpdateSyncPairing; the daemon
  // broadcasts the change back through the Attach stream which
  // re-renders this card with the new state. We send the full
  // current pairing (the daemon's UpdateSyncPairing merge needs
  // every editable field), only flipping disabled.
  const toggle = document.createElement("label");
  toggle.className = "toggle-switch";
  toggle.title = !sel.disabled
    ? "enabled — click to pause the scheduler for this job"
    : "disabled — click to resume scheduled runs";
  const tinput = document.createElement("input");
  tinput.type = "checkbox";
  tinput.checked = !sel.disabled;
  const tslider = document.createElement("span");
  tslider.className = "slider";
  toggle.appendChild(tinput);
  toggle.appendChild(tslider);
  tinput.addEventListener("change", async () => {
    const payload = {
      id: sel.id,
      name: sel.name || "",
      sourcePath: sel.sourcePath,
      destPath: sel.destPath,
      intervalMinutes: sel.intervalMinutes || 0,
      excludes: (sel.excludes || []).slice(),
      disabled: !tinput.checked,
    };
    try { await callUnary("UpdateSyncPairing", { pairing: payload }); }
    catch (e) {
      tinput.checked = !tinput.checked; // revert optimistic flip
      showInfo(e.message);
    }
  });
  actions.appendChild(runBtn);
  actions.appendChild(logsBtn);
  actions.appendChild(editBtn);
  actions.appendChild(rmBtn);
  actions.appendChild(toggle);
  card.appendChild(actions);
  return card;
}

function openSyncPairingsManager() {
  renderSyncPairingsManager();
  syncPairingsDialog.showModal();
}

syncPairingsDialog.querySelector(".dlg-x").onclick = () => syncPairingsDialog.close();
// Sync Jobs is now the F10 shortcut — its handler in SHORTCUTS calls
// openSyncPairingsManager() directly, so no separate click wiring is
// needed here.

bootstrap();
