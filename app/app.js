/* Mneme — static frontend (no external dependencies) */
(function () {
  "use strict";

  const SEARCH_PAGE_SIZE = 180;
  const SEARCH_DEBOUNCE_MS = 150;

  const ICON = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6L19 12z"/></svg>',
    live: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="2.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="8.2" stroke-dasharray="3.2 3.4"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 20.4l-1.3-1.2C5.9 14.8 3 12.1 3 8.8 3 6.1 5.1 4 7.8 4c1.5 0 3 .7 4.2 2 1.2-1.3 2.7-2 4.2-2C18.9 4 21 6.1 21 8.8c0 3.3-2.9 6-7.7 10.4L12 20.4z"/></svg>',
    external: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>'
  };

  const els = {
    header: document.querySelector(".site-header"),
    heroSummary: document.getElementById("hero-summary"),
    statAssets: document.getElementById("stat-assets"),
    statImages: document.getElementById("stat-images"),
    statVideos: document.getElementById("stat-videos"),
    statFavorites: document.getElementById("stat-favorites"),
    toolbarWrap: document.getElementById("toolbar-wrap"),
    yearSelect: document.getElementById("year-select"),
    monthSelect: document.getElementById("month-select"),
    typeButtons: Array.from(document.querySelectorAll(".seg-btn")),
    favToggle: document.getElementById("fav-toggle"),
    resetFilters: document.getElementById("reset-filters"),
    resultInfo: document.getElementById("result-info"),
    timeline: document.getElementById("timeline"),
    timelineSections: document.getElementById("timeline-sections"),
    timelineEmpty: document.getElementById("timeline-empty"),
    emptyReset: document.getElementById("empty-reset"),
    searchView: document.getElementById("search-view"),
    searchTitle: document.getElementById("search-title"),
    searchCount: document.getElementById("search-count"),
    searchLoading: document.getElementById("search-loading"),
    searchGrid: document.getElementById("search-grid"),
    searchEmpty: document.getElementById("search-empty"),
    searchMore: document.getElementById("search-more"),
    searchEmptyClear: document.getElementById("search-empty-clear"),
    searchInput: document.getElementById("search-input"),
    searchClear: document.getElementById("search-clear"),
    fatalError: document.getElementById("fatal-error"),
    fatalMessage: document.getElementById("fatal-message"),
    fatalRetry: document.getElementById("fatal-retry"),
    footerMeta: document.getElementById("footer-meta"),
    lightbox: document.getElementById("lightbox"),
    lightboxPanel: document.getElementById("lightbox-panel"),
    lbMedia: document.getElementById("lb-media"),
    lbStage: document.getElementById("lb-stage"),
    lbInfo: document.getElementById("lb-info"),
    lbBadge: document.getElementById("lb-badge"),
    lbTitle: document.getElementById("lb-title"),
    lbDownload: document.getElementById("lb-download"),
    lbDownloadLabel: document.getElementById("lb-download-label"),
    lbClose: document.getElementById("lb-close"),
    lbPrev: document.getElementById("lb-prev"),
    lbNext: document.getElementById("lb-next"),
    toast: document.getElementById("toast")
  };

  const state = {
    manifest: null,
    shardPromises: new Map(),
    assetMap: new Map(),
    searchIndex: null,
    searchPromise: null,
    searchResults: [],
    searchShown: 0,
    searchQuery: "",
    searchMode: false,
    searchRunToken: 0,
    searchDebounce: 0,
    timelineScrollY: 0,
    filters: { year: "", month: "", type: "all", favOnly: false },
    sections: [],
    observer: null,
    renderId: 0,
    toastTimer: 0,
    lb: {
      open: false,
      entries: [],
      index: -1,
      asset: null,
      lastFocus: null,
      navToken: 0,
      mediaToken: 0
    }
  };

  /* ---------- Formatting helpers ---------- */

  function pad2(value) {
    return String(value).padStart(2, "0");
  }

  function formatNumber(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return number.toLocaleString("en-US");
  }

  function formatMonthLabel(key) {
    const date = new Date(`${key}-01T00:00:00`);
    return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long" }).format(date);
  }

  function formatDateTime(takenAt) {
    if (typeof takenAt !== "string" || takenAt.length < 16) return takenAt || "";
    const date = new Date(takenAt);
    if (Number.isNaN(date.getTime())) return takenAt;
    return new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    }).format(date);
  }

  function formatShortDate(takenAt) {
    if (typeof takenAt !== "string" || takenAt.length < 10) return takenAt || "";
    return `${takenAt.slice(0, 4)}.${takenAt.slice(5, 7)}.${takenAt.slice(8, 10)}`;
  }

  function formatBytes(bytes) {
    const number = Number(bytes);
    if (!Number.isFinite(number) || number < 0) return "—";
    if (number < 1024) return `${number} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let value = number / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(digits).replace(/\.0+$|(\.\d*[1-9])0+$/, "$1")} ${units[unit]}`;
  }

  function formatDuration(ms) {
    const number = Number(ms);
    if (!Number.isFinite(number) || number < 0) return "";
    const totalSeconds = Math.round(number / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
    return `${minutes}:${pad2(seconds)}`;
  }

  function trimNumber(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "";
    const rounded = Math.round(number * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function formatExposure(value) {
    const text = String(value || "").trim();
    if (!text) return "";
    if (/^\d+(\.\d+)?$/.test(text)) {
      const number = parseFloat(text);
      if (!Number.isFinite(number) || number <= 0) return text;
      if (number >= 1) return `${trimNumber(number)} s`;
      return `1/${Math.round(1 / number)} s`;
    }
    return /s$/i.test(text) ? text : `${text} s`;
  }

  function getExtension(name) {
    const match = /\.([A-Za-z0-9]+)$/.exec(name || "");
    return match ? match[1].toUpperCase() : "";
  }

  function typeLabel(asset) {
    if (asset.type === "video") return "Video";
    if (asset.live) return "Live photo";
    return "Photo";
  }

  function formatGeneratedAt(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    try {
      return new Intl.DateTimeFormat("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      }).format(date);
    } catch (error) {
      return date.toLocaleString();
    }
  }

  function normalizeQuery(input) {
    let query = String(input || "").trim().toLowerCase();
    query = query.replace(/(^|\s)(\d{4})[/.](\d{1,2})(?:[/.](\d{1,2}))?(?=\s|$)/g, function (_match, prefix, year, month, day) {
      return `${prefix}${year}-${pad2(month)}${day ? `-${pad2(day)}` : ""}`;
    });
    query = query.replace(/(^|\s)(\d{4})-(\d{1,2})(?:-(\d{1,2}))?(?=\s|$)/g, function (_match, prefix, year, month, day) {
      return `${prefix}${year}-${pad2(month)}${day ? `-${pad2(day)}` : ""}`;
    });
    return query;
  }

  /* ---------- Small UI helpers ---------- */

  function showToast(message) {
    window.clearTimeout(state.toastTimer);
    els.toast.textContent = message;
    els.toast.hidden = false;
    state.toastTimer = window.setTimeout(function () {
      els.toast.hidden = true;
    }, 3200);
  }

  function makeBadge(className, iconHtml, text, title) {
    const badge = document.createElement("span");
    badge.className = `badge ${className}`;
    if (title) badge.title = title;
    if (iconHtml) badge.insertAdjacentHTML("afterbegin", iconHtml);
    if (text) badge.appendChild(document.createTextNode(text));
    return badge;
  }

  function buildBadges(asset) {
    const wrap = document.createElement("span");
    wrap.className = "card-badges";
    if (asset.type === "video") {
      const duration = formatDuration(asset.durationMs);
      const badge = makeBadge("badge-video", ICON.play, duration ? ` ${duration}` : " Video", "Video");
      wrap.appendChild(badge);
    }
    if (asset.live) {
      wrap.appendChild(makeBadge("badge-live", ICON.live, " Live", "Live photo"));
    }
    if (asset.fav) {
      const fav = makeBadge("badge-fav", ICON.heart, "", "Favorite");
      fav.setAttribute("aria-label", "Favorite");
      wrap.appendChild(fav);
    }
    return wrap.childNodes.length ? wrap : null;
  }

  function buildThumbFrame(asset) {
    const frame = document.createElement("span");
    frame.className = "card-frame loading";
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.draggable = false;

    function markLoaded() {
      frame.classList.remove("loading", "is-error");
      frame.classList.add("is-loaded");
    }
    function markError() {
      frame.classList.remove("loading", "is-loaded");
      frame.classList.add("is-error");
    }

    img.addEventListener("load", markLoaded);
    img.addEventListener("error", markError);
    frame.appendChild(img);
    if (asset.thumb) {
      img.src = asset.thumb;
    } else {
      markError();
    }
    return frame;
  }

  function buildCardAriaLabel(asset) {
    const parts = [formatDateTime(asset.takenAt), asset.name, typeLabel(asset)];
    if (asset.type === "video" && asset.durationMs != null) parts.push(formatDuration(asset.durationMs));
    if (asset.fav) parts.push("Favorite");
    return parts.join("，");
  }

  function createPhotoCard(asset) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "card";
    button.dataset.id = asset.id;
    button.dataset.month = asset.month;
    button.title = asset.name;
    button.setAttribute("aria-label", buildCardAriaLabel(asset));
    button.appendChild(buildThumbFrame(asset));
    const badges = buildBadges(asset);
    if (badges) button.appendChild(badges);
    return button;
  }

  function createSearchCard(item) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "result-card";
    button.dataset.id = item.id;
    button.dataset.month = item.month;
    button.title = item.name;

    const thumb = document.createElement("span");
    thumb.className = "result-thumb";
    const pseudoAsset = { id: item.id, thumb: `/thumb/${item.id}.webp`, type: item.type };
    thumb.appendChild(buildThumbFrame(pseudoAsset));
    if (item.type === "video") {
      const badges = document.createElement("span");
      badges.className = "card-badges";
      badges.appendChild(makeBadge("badge-video", ICON.play, " Video", "Video"));
      thumb.appendChild(badges);
    }
    button.appendChild(thumb);

    const meta = document.createElement("span");
    meta.className = "result-meta";
    const name = document.createElement("span");
    name.className = "result-name";
    name.textContent = item.name;
    const date = document.createElement("span");
    date.className = "result-date";
    date.textContent = `${item.date} · ${item.type === "video" ? "Video" : "Photo"}`;
    meta.appendChild(name);
    meta.appendChild(date);
    button.appendChild(meta);

    button.dataset.searchIndex = String(state.searchShown);
    return button;
  }

  /* ---------- Data loading ---------- */

  function loadMonth(key) {
    if (!state.shardPromises.has(key)) {
      const promise = fetch(`/index/months/${encodeURIComponent(key)}.json`, { cache: "no-cache" })
        .then(function (response) {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        })
        .then(function (assets) {
          if (!Array.isArray(assets)) throw new Error("invalid month shard");
          for (const asset of assets) {
            state.assetMap.set(asset.id, asset);
          }
          return assets;
        })
        .catch(function (error) {
          state.shardPromises.delete(key);
          throw error;
        });
      state.shardPromises.set(key, promise);
    }
    return state.shardPromises.get(key);
  }

  function ensureSearchIndex() {
    if (state.searchIndex) return Promise.resolve(state.searchIndex);
    if (!state.searchPromise) {
      state.searchPromise = fetch("/index/search.json", { cache: "no-cache" })
        .then(function (response) {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        })
        .then(function (data) {
          if (!data || !Array.isArray(data.items)) throw new Error("invalid search index");
          const items = data.items.map(function (row) {
            const id = row[0];
            const name = row[1];
            const date = row[2];
            const type = row[3];
            const month = row[4];
            const hay = `${name} ${date} ${String(date).replace(/-/g, "")} ${month} ${type === "video" ? "video" : "photo image"}`.toLowerCase();
            return { id, name, date, type, month, hay };
          });
          state.searchIndex = items;
          return items;
        })
        .catch(function (error) {
          state.searchPromise = null;
          throw error;
        });
    }
    return state.searchPromise;
  }

  /* ---------- Hero / toolbar ---------- */

  function populateHero(manifest) {
    const counts = manifest.counts;
    els.statAssets.textContent = formatNumber(counts.assets);
    els.statImages.textContent = formatNumber(counts.images);
    els.statVideos.textContent = formatNumber(counts.videos);
    els.statFavorites.textContent = formatNumber(counts.favorites);

    const first = manifest.range && manifest.range.first ? manifest.range.first.slice(0, 7) : "";
    const last = manifest.range && manifest.range.last ? manifest.range.last.slice(0, 7) : "";
    const firstLabel = first ? formatMonthLabel(first) : "";
    const lastLabel = last ? formatMonthLabel(last) : "";
    const pieces = [];
    if (firstLabel && lastLabel) pieces.push(`${firstLabel} to ${lastLabel}`);
    pieces.push(`Media across ${formatNumber(counts.years)} ${counts.years === 1 ? "year" : "years"}`);
    if (counts.livePhotos) pieces.push(`${formatNumber(counts.livePhotos)} live ${counts.livePhotos === 1 ? "photo" : "photos"}`);
    pieces.push("Original files preserved and available to download");
    els.heroSummary.textContent = pieces.join(" · ");

    if (manifest.generatedAt) {
      const version = manifest.source && manifest.source.immichVersion && manifest.source.immichVersion !== "unknown"
        ? ` · Immich ${manifest.source.immichVersion}`
        : "";
      els.footerMeta.textContent = `Index updated ${formatGeneratedAt(manifest.generatedAt)}${version}`;
    }
  }

  function populateYearSelect(manifest) {
    const fragment = document.createDocumentFragment();
    for (const entry of manifest.years) {
      const option = document.createElement("option");
      option.value = String(entry.year);
      option.textContent = `${entry.year} (${formatNumber(entry.count)})`;
      fragment.appendChild(option);
    }
    els.yearSelect.appendChild(fragment);
  }

  function monthsForFilters() {
    const filters = state.filters;
    const result = [];
    for (const month of state.manifest.months) {
      if (filters.year && month.key.slice(0, 4) !== filters.year) continue;
      if (filters.month && month.key.slice(5, 7) !== filters.month) continue;
      let count;
      if (filters.favOnly) {
        if (filters.type === "image") count = month.favoriteImages || 0;
        else if (filters.type === "video") count = month.favoriteVideos || 0;
        else count = month.favorites || 0;
      } else if (filters.type === "image") count = month.images;
      else if (filters.type === "video") count = month.videos;
      else count = month.count;
      if (count > 0) result.push({ entry: month, count });
    }
    return result;
  }

  function assetMatchesFilters(asset) {
    const filters = state.filters;
    if (filters.type !== "all" && asset.type !== filters.type) return false;
    if (filters.favOnly && !asset.fav) return false;
    return true;
  }

  function updateToolbar(totalCount) {
    const filters = state.filters;
    const active = Boolean(filters.year || filters.month || filters.type !== "all" || filters.favOnly);
    els.resetFilters.hidden = !active;
    els.yearSelect.value = filters.year;
    els.monthSelect.value = filters.month;
    for (const button of els.typeButtons) {
      const selected = button.dataset.type === filters.type;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    }
    els.favToggle.setAttribute("aria-pressed", filters.favOnly ? "true" : "false");
    els.resultInfo.textContent = active
      ? `${formatNumber(totalCount)} filtered items`
      : `${formatNumber(totalCount)} items`;
  }

  function scrollToTimelineTop() {
    const headerHeight = els.header ? els.header.offsetHeight : 0;
    const top = els.timeline.getBoundingClientRect().top + window.scrollY - headerHeight - 8;
    if (window.scrollY > top) {
      window.scrollTo(0, Math.max(0, top));
    }
  }

  /* ---------- Timeline rendering & lazy loading ---------- */

  function renderTimeline() {
    state.renderId += 1;
    const renderId = state.renderId;

    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    els.timelineSections.replaceChildren();
    state.sections = [];

    const months = monthsForFilters();
    const total = months.reduce(function (sum, item) { return sum + item.count; }, 0);
    updateToolbar(total);

    if (!months.length) {
      els.timelineEmpty.hidden = false;
      return;
    }
    els.timelineEmpty.hidden = true;

    const fragment = document.createDocumentFragment();
    for (const { entry, count } of months) {
      const section = document.createElement("section");
      section.className = "month-section";
      section.dataset.month = entry.key;

      const header = document.createElement("header");
      header.className = "month-header";
      const title = document.createElement("h2");
      title.id = `month-${entry.key}`;
      title.textContent = formatMonthLabel(entry.key);
      header.appendChild(title);

      const countEl = document.createElement("span");
      countEl.className = "month-count";
      countEl.textContent = `${formatNumber(count)} items`;
      header.appendChild(countEl);
      section.appendChild(header);
      section.setAttribute("aria-labelledby", title.id);

      const grid = document.createElement("div");
      grid.className = "photo-grid";
      grid.dataset.month = entry.key;
      const skeletonCount = Math.min(Math.max(count, 3), 8);
      for (let i = 0; i < skeletonCount; i += 1) {
        const skeleton = document.createElement("span");
        skeleton.className = "card-skeleton";
        skeleton.setAttribute("aria-hidden", "true");
        grid.appendChild(skeleton);
      }
      section.appendChild(grid);

      state.sections.push({
        key: entry.key,
        entry,
        countEl,
        sectionEl: section,
        gridEl: grid,
        loaded: false,
        loading: false,
        failed: false,
        assets: [],
        renderId
      });
      fragment.appendChild(section);
    }
    els.timelineSections.appendChild(fragment);
    setupObserver();
  }

  function setupObserver() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    if (state.searchMode || !state.sections.length) return;
    if (!("IntersectionObserver" in window)) {
      for (const section of state.sections) {
        if (!section.loaded) loadSection(section);
      }
      return;
    }
    state.observer = new IntersectionObserver(
      function (entries, observer) {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const section = state.sections.find(function (item) {
            return item.sectionEl === entry.target;
          });
          if (!section) continue;
          observer.unobserve(entry.target);
          if (!section.loaded && !section.loading) loadSection(section);
        }
      },
      { rootMargin: "900px 0px 900px 0px", threshold: 0.01 }
    );
    for (const section of state.sections) {
      if (!section.loaded && !section.loading && !section.failed) {
        state.observer.observe(section.sectionEl);
      }
    }
  }

  async function loadSection(section) {
    if (section.loaded || section.loading) return;
    section.loading = true;
    section.failed = false;
    try {
      const assets = await loadMonth(section.key);
      if (section.renderId !== state.renderId) return;
      section.assets = assets.filter(assetMatchesFilters);
      section.loaded = true;
      renderSection(section);
    } catch (error) {
      if (section.renderId !== state.renderId) return;
      console.error("Failed to load month", section.key, error);
      section.failed = true;
      renderSectionError(section);
    } finally {
      section.loading = false;
    }
  }

  function renderSection(section) {
    if (!section.assets.length) {
      section.sectionEl.hidden = true;
      return;
    }
    section.sectionEl.hidden = false;
    section.countEl.textContent = `${formatNumber(section.assets.length)} items`;
    const fragment = document.createDocumentFragment();
    for (const asset of section.assets) {
      fragment.appendChild(createPhotoCard(asset));
    }
    section.gridEl.replaceChildren(fragment);
  }

  function renderSectionError(section) {
    const message = document.createElement("div");
    message.className = "month-message";
    const text = document.createElement("span");
    text.textContent = "The index for this month could not be loaded.";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "text-btn";
    retry.textContent = "Retry";
    retry.addEventListener("click", function () {
      if (section.loading) return;
      section.failed = false;
      section.gridEl.replaceChildren();
      for (let i = 0; i < 3; i += 1) {
        const skeleton = document.createElement("span");
        skeleton.className = "card-skeleton";
        skeleton.setAttribute("aria-hidden", "true");
        section.gridEl.appendChild(skeleton);
      }
      loadSection(section);
    });
    message.appendChild(text);
    message.appendChild(retry);
    section.gridEl.replaceChildren(message);
  }

  function applyFilters() {
    renderTimeline();
    scrollToTimelineTop();
  }

  function resetFilters() {
    state.filters = { year: "", month: "", type: "all", favOnly: false };
    applyFilters();
  }

  function getTimelineEntries() {
    const entries = [];
    for (const section of state.sections) {
      if (!section.loaded) continue;
      for (const asset of section.assets) {
        entries.push({ id: asset.id, month: section.key, asset });
      }
    }
    return entries;
  }

  /* ---------- Search ---------- */

  function enterSearchMode() {
    if (state.searchMode) return;
    state.searchMode = true;
    state.timelineScrollY = window.scrollY;
    els.timeline.hidden = true;
    els.toolbarWrap.hidden = true;
    els.searchView.hidden = false;
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
  }

  function leaveSearchMode() {
    if (!state.searchMode) return;
    state.searchMode = false;
    els.searchView.hidden = true;
    els.timeline.hidden = false;
    els.toolbarWrap.hidden = false;
    els.searchLoading.hidden = true;
    els.searchEmpty.hidden = true;
    els.searchGrid.replaceChildren();
    els.searchMore.hidden = true;
    state.searchResults = [];
    state.searchShown = 0;
    setupObserver();
    window.scrollTo(0, Math.max(0, state.timelineScrollY));
  }

  function clearSearch(focusInput) {
    window.clearTimeout(state.searchDebounce);
    els.searchInput.value = "";
    els.searchClear.hidden = true;
    state.searchQuery = "";
    state.searchRunToken += 1;
    leaveSearchMode();
    if (focusInput) els.searchInput.focus();
  }

  async function runSearch(rawQuery) {
    const query = String(rawQuery || "").trim();
    state.searchQuery = query;
    els.searchClear.hidden = !els.searchInput.value;
    if (!query) {
      state.searchRunToken += 1;
      leaveSearchMode();
      return;
    }

    enterSearchMode();
    const tokens = normalizeQuery(query).split(/\s+/).filter(Boolean);
    if (!tokens.length) {
      state.searchRunToken += 1;
      leaveSearchMode();
      return;
    }

    const runToken = ++state.searchRunToken;
    els.searchTitle.textContent = `Search results for "${query}"`;
    els.searchCount.textContent = "";
    els.searchLoading.hidden = false;
    els.searchEmpty.hidden = true;
    els.searchMore.hidden = true;
    els.searchGrid.replaceChildren();
    state.searchResults = [];
    state.searchShown = 0;

    try {
      const items = await ensureSearchIndex();
      if (runToken !== state.searchRunToken || state.searchQuery !== query) return;
      const results = [];
      for (const item of items) {
        let matched = true;
        for (const token of tokens) {
          if (!item.hay.includes(token)) {
            matched = false;
            break;
          }
        }
        if (matched) results.push(item);
      }
      state.searchResults = results;
      state.searchShown = 0;
      els.searchLoading.hidden = true;
      els.searchCount.textContent = `${formatNumber(results.length)} items`;
      if (!results.length) {
        els.searchEmpty.hidden = false;
        return;
      }
      renderSearchPage(true);
    } catch (error) {
      if (runToken !== state.searchRunToken) return;
      console.error("Failed to load search index", error);
      els.searchLoading.hidden = true;
      els.searchTitle.textContent = "Search results";
      els.searchCount.textContent = "";
      els.searchEmpty.hidden = false;
      showToast("The search index could not be loaded. Please try again.");
    }
  }

  function renderSearchPage(reset) {
    if (reset) {
      state.searchShown = 0;
      els.searchGrid.replaceChildren();
    }
    const start = state.searchShown;
    const end = Math.min(state.searchResults.length, start + SEARCH_PAGE_SIZE);
    const fragment = document.createDocumentFragment();
    for (let i = start; i < end; i += 1) {
      state.searchShown = i;
      fragment.appendChild(createSearchCard(state.searchResults[i]));
    }
    state.searchShown = end;
    els.searchGrid.appendChild(fragment);
    const remaining = state.searchResults.length - end;
    els.searchMore.hidden = remaining <= 0;
    if (remaining > 0) {
      els.searchMore.textContent = `Load more (${formatNumber(remaining)} remaining)`;
    }
  }

  function triggerSearchFromInput() {
    window.clearTimeout(state.searchDebounce);
    const value = els.searchInput.value.trim();
    els.searchClear.hidden = !els.searchInput.value;
    if (!value) {
      state.searchQuery = "";
      state.searchRunToken += 1;
      leaveSearchMode();
      return;
    }
    runSearch(value);
  }

  /* ---------- Lightbox ---------- */

  async function openLightbox(entries, index) {
    if (!entries.length || index < 0 || index >= entries.length) return;
    const lb = state.lb;
    const navToken = ++lb.navToken;
    const entry = entries[index];
    let asset = entry.asset || state.assetMap.get(entry.id);
    if (!asset) {
      try {
        const assets = await loadMonth(entry.month);
        asset = assets.find(function (item) { return item.id === entry.id; }) || state.assetMap.get(entry.id);
      } catch (error) {
        asset = null;
      }
      if (navToken !== lb.navToken) return;
    }
    if (!asset) {
      showToast("Unable to load this media. Please try again.");
      return;
    }
    if (!lb.open) {
      const active = document.activeElement;
      lb.lastFocus = active && typeof active.focus === "function" ? active : null;
    }
    lb.open = true;
    lb.entries = entries;
    lb.index = index;
    lb.asset = asset;
    els.lightbox.hidden = false;
    document.body.classList.add("modal-open");
    renderLightbox(asset);
    prefetchNeighbors();
    if (document.activeElement !== els.lbPrev && document.activeElement !== els.lbNext) {
      els.lbClose.focus({ preventScroll: true });
    }
  }

  function closeLightbox() {
    const lb = state.lb;
    if (!lb.open) return;
    lb.open = false;
    lb.navToken += 1;
    lb.entries = [];
    lb.index = -1;
    lb.asset = null;
    stopMedia();
    els.lbInfo.replaceChildren();
    els.lightbox.hidden = true;
    document.body.classList.remove("modal-open");
    const focusTarget = lb.lastFocus;
    lb.lastFocus = null;
    if (focusTarget && document.contains(focusTarget)) {
      try {
        focusTarget.focus({ preventScroll: true });
      } catch (error) {
        /* ignore */
      }
    }
  }

  async function navigateLightbox(delta) {
    const lb = state.lb;
    if (!lb.open) return;
    const nextIndex = lb.index + delta;
    if (nextIndex < 0 || nextIndex >= lb.entries.length) return;
    await openLightbox(lb.entries, nextIndex);
  }

  function prefetchNeighbors() {
    const lb = state.lb;
    for (const offset of [-1, 1]) {
      const entry = lb.entries[lb.index + offset];
      if (!entry) continue;
      const asset = entry.asset || state.assetMap.get(entry.id);
      if (!asset || asset.type !== "image") continue;
      const src = asset.preview || asset.thumb;
      if (!src) continue;
      const image = new Image();
      image.src = src;
    }
  }

  function stopMedia() {
    state.lb.mediaToken += 1;
    const videos = els.lbMedia.querySelectorAll("video");
    for (const video of videos) {
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch (error) {
        /* ignore */
      }
    }
    els.lbMedia.replaceChildren();
    return state.lb.mediaToken;
  }

  function renderLightbox(asset) {
    const lb = state.lb;
    els.lbTitle.textContent = asset.name;
    els.lbTitle.title = asset.name;
    els.lbBadge.textContent = typeLabel(asset);

    const downloadLabel = asset.type === "video" ? "Download original video" : "Download original";
    els.lbDownload.href = `${asset.original.url}?download=1`;
    els.lbDownload.setAttribute("download", asset.original.filename);
    els.lbDownload.setAttribute("aria-label", `${downloadLabel}：${asset.original.filename}`);
    els.lbDownloadLabel.textContent = downloadLabel;

    const multi = lb.entries.length > 1;
    els.lbPrev.hidden = !multi;
    els.lbNext.hidden = !multi;
    els.lbPrev.disabled = lb.index <= 0;
    els.lbNext.disabled = lb.index >= lb.entries.length - 1;

    renderMedia(asset);
    renderLightboxInfo(asset);
    els.lbInfo.scrollTop = 0;
  }

  function mediaSources(asset) {
    const extension = getExtension(asset.name);
    const sources = [];
    if (extension === "GIF") sources.push(asset.original.url);
    if (asset.preview) sources.push(asset.preview);
    if (asset.thumb) sources.push(asset.thumb);
    if (asset.original && asset.original.url) sources.push(asset.original.url);
    return Array.from(new Set(sources.filter(Boolean)));
  }

  function showMediaMessage(container, title, detail, download) {
    const box = document.createElement("div");
    box.className = "lb-media-message";
    const strong = document.createElement("strong");
    strong.textContent = title;
    box.appendChild(strong);
    if (detail) {
      const paragraph = document.createElement("span");
      paragraph.textContent = detail;
      box.appendChild(paragraph);
    }
    if (download) {
      const link = document.createElement("a");
      link.className = "btn";
      link.href = `${download.url}?download=1`;
      link.setAttribute("download", download.filename);
      link.textContent = download.label || "Download original";
      box.appendChild(link);
    }
    container.replaceChildren(box);
  }

  function renderMedia(asset) {
    stopMedia();
    const token = state.lb.mediaToken;
    const media = els.lbMedia;

    if (asset.type === "video") {
      mountVideo(media, token, asset.playback.url, asset.preview || asset.thumb, asset, false);
      return;
    }

    const sources = mediaSources(asset);
    if (!sources.length) {
      showMediaMessage(media, "Preview unavailable", "This file has no thumbnail or preview image.", {
        url: asset.original.url,
        filename: asset.original.filename,
        label: "Download original"
      });
      return;
    }

    const image = document.createElement("img");
    image.className = "lb-image";
    image.alt = asset.name;
    image.decoding = "async";
    image.draggable = false;
    let sourceIndex = 0;

    image.addEventListener("error", function () {
      if (token !== state.lb.mediaToken) return;
      sourceIndex += 1;
      if (sourceIndex < sources.length) {
        image.src = sources[sourceIndex];
      } else {
        showMediaMessage(media, "Unable to display this photo", "Your browser may not support this format. Download the original file to view it.", {
          url: asset.original.url,
          filename: asset.original.filename,
          label: "Download original"
        });
      }
    });
    image.src = sources[0];
    media.appendChild(image);

    if (asset.live) {
      const liveButton = document.createElement("button");
      liveButton.type = "button";
      liveButton.className = "lb-live-btn";
      liveButton.insertAdjacentHTML("afterbegin", ICON.live);
      liveButton.appendChild(document.createTextNode(" Play live photo"));
      liveButton.setAttribute("aria-label", "Play live photo");
      liveButton.addEventListener("click", function () {
        playLive(asset);
      });
      media.appendChild(liveButton);
    }
  }

  function videoMime(url) {
    const clean = String(url || "").split("?")[0].toLowerCase();
    if (clean.endsWith(".mp4") || clean.endsWith(".m4v")) return "video/mp4";
    if (clean.endsWith(".mov")) return "video/quicktime";
    if (clean.endsWith(".webm")) return "video/webm";
    return "";
  }

  function mountVideo(container, token, url, poster, asset, autoplay) {
    const video = document.createElement("video");
    video.className = "lb-video";
    video.controls = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.preload = "metadata";
    if (poster) video.poster = poster;

    let failed = false;
    function onFailure() {
      if (failed || token !== state.lb.mediaToken) return;
      failed = true;
      showVideoError(container, asset);
    }
    video.addEventListener("error", onFailure);

    const source = document.createElement("source");
    source.src = url;
    const mime = videoMime(url);
    if (mime) source.type = mime;
    source.addEventListener("error", onFailure);
    video.appendChild(source);
    container.replaceChildren(video);
    video.load();
    if (autoplay) {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(function () {
          /* autoplay rejection is fine; controls remain available */
        });
      }
    }
  }

  function showVideoError(container, asset) {
    if (asset.type === "video") {
      showMediaMessage(
        container,
        "This browser cannot play this video",
        "The video may use HEVC/H.265 or QuickTime encoding. Download the original and open it in a local player.",
        {
          url: asset.original.url,
          filename: asset.original.filename,
          label: "Download original video"
        }
      );
    } else {
      showMediaMessage(
        container,
        "This browser cannot play the Live Photo video",
        "The video may use HEVC/H.265 or QuickTime encoding. You can still download the Live Photo or original image.",
        {
          url: asset.live.url,
          filename: asset.live.filename,
          label: "Download Live Photo"
        }
      );
    }
  }

  function playLive(asset) {
    const live = asset.live;
    if (!live) return;
    const token = stopMedia();
    mountVideo(els.lbMedia, token, live.playback.url, live.preview || live.thumb || asset.preview || asset.thumb, asset, true);
  }

  function appendInfoRow(list, label, value, options) {
    const opts = options || {};
    const row = document.createElement("div");
    row.className = "info-row";
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    if (opts.long) dd.classList.add("info-long");
    if (opts.node) {
      dd.appendChild(value);
    } else {
      dd.textContent = value;
    }
    row.appendChild(dt);
    row.appendChild(dd);
    list.appendChild(row);
  }

  function renderLightboxInfo(asset) {
    const info = els.lbInfo;
    info.replaceChildren();

    const date = document.createElement("p");
    date.className = "lb-info-date";
    date.textContent = formatDateTime(asset.takenAt);
    info.appendChild(date);

    const subParts = [typeLabel(asset)];
    const extension = getExtension(asset.name);
    if (extension) subParts.push(extension);
    if (asset.width && asset.height) subParts.push(`${asset.width} × ${asset.height}`);
    const sub = document.createElement("p");
    sub.className = "lb-info-sub";
    sub.textContent = subParts.join(" · ");
    info.appendChild(sub);

    const list = document.createElement("dl");
    list.className = "info-list";

    appendInfoRow(list, "Filename", asset.name, { long: true });
    appendInfoRow(list, "Size", formatBytes(asset.bytes));

    if (asset.type === "video" && asset.durationMs != null) {
      appendInfoRow(list, "Duration", formatDuration(asset.durationMs));
    }

    const exif = asset.exif || {};
    const camera = [exif.make, exif.model].filter(Boolean).join(" ");
    if (camera) appendInfoRow(list, "Camera", camera);
    if (exif.lens) appendInfoRow(list, "Lens", exif.lens);
    if (exif.aperture != null) appendInfoRow(list, "Aperture", `f/${trimNumber(exif.aperture)}`);
    if (exif.focalLength != null) appendInfoRow(list, "Focal length", `${trimNumber(exif.focalLength)} mm`);
    if (exif.exposureTime) appendInfoRow(list, "Exposure", formatExposure(exif.exposureTime));
    if (exif.iso != null) appendInfoRow(list, "ISO", String(exif.iso));
    if (exif.fps != null) appendInfoRow(list, "Frame rate", `${trimNumber(exif.fps)} fps`);

    const location = asset.location || {};
    const placeText = Array.from(new Set([location.city, location.state, location.country].filter(Boolean))).join(" · ");
    if (placeText) appendInfoRow(list, "Location", placeText);
    if (location.lat != null && location.lon != null) {
      const link = document.createElement("a");
      link.className = "info-link";
      link.href = `https://www.openstreetmap.org/?mlat=${location.lat}&mlon=${location.lon}#map=15/${location.lat}/${location.lon}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = `${Number(location.lat).toFixed(6)}, ${Number(location.lon).toFixed(6)}`;
      link.title = "View on OpenStreetMap";
      appendInfoRow(list, "Coordinates", link, { node: true });
    }
    if (asset.fav) appendInfoRow(list, "Favorite", "Favorite");
    if (asset.live) {
      const liveLink = document.createElement("a");
      liveLink.className = "info-download-link";
      liveLink.href = `${asset.live.url}?download=1`;
      liveLink.setAttribute("download", asset.live.filename);
      const liveDuration = formatDuration(asset.live.durationMs);
      liveLink.textContent = `Download Live Photo${liveDuration ? ` (${liveDuration})` : ""}`;
      appendInfoRow(list, "Live video", liveLink, { node: true });
    }
    if (asset.description) {
      appendInfoRow(list, "Description", asset.description, { long: true });
    }

    info.appendChild(list);

    const note = document.createElement("p");
    note.className = "info-note";
    note.textContent = "Previews use thumbnails already created by Immich; the download button delivers the original, unmodified file.";
    info.appendChild(note);
  }

  function trapFocus(event) {
    const focusable = Array.from(
      els.lightboxPanel.querySelectorAll('button:not([disabled]):not([hidden]), a[href], video[controls], [tabindex]:not([tabindex="-1"])')
    ).filter(function (element) {
      return element.offsetParent !== null || element.tagName === "VIDEO";
    });
    if (!focusable.length) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !els.lightboxPanel.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !els.lightboxPanel.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  function onGlobalKeydown(event) {
    if (state.lb.open) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeLightbox();
        return;
      }
      if (event.key === "Tab") {
        trapFocus(event);
        return;
      }
      const targetTag = event.target && event.target.tagName ? event.target.tagName : "";
      if (targetTag === "VIDEO") return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        navigateLightbox(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        navigateLightbox(1);
      }
      return;
    }

    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const tag = event.target && event.target.tagName ? event.target.tagName : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (event.key === "/") {
      event.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
    }
  }

  /* ---------- Events ---------- */

  function bindEvents() {
    els.yearSelect.addEventListener("change", function () {
      state.filters.year = els.yearSelect.value;
      applyFilters();
    });
    els.monthSelect.addEventListener("change", function () {
      state.filters.month = els.monthSelect.value;
      applyFilters();
    });
    for (const button of els.typeButtons) {
      button.addEventListener("click", function () {
        state.filters.type = button.dataset.type || "all";
        applyFilters();
      });
    }
    els.favToggle.addEventListener("click", function () {
      state.filters.favOnly = !state.filters.favOnly;
      applyFilters();
    });
    els.resetFilters.addEventListener("click", resetFilters);
    els.emptyReset.addEventListener("click", resetFilters);

    els.searchInput.addEventListener("input", function () {
      els.searchClear.hidden = !els.searchInput.value;
      window.clearTimeout(state.searchDebounce);
      const value = els.searchInput.value.trim();
      if (!value) {
        state.searchQuery = "";
        state.searchRunToken += 1;
        leaveSearchMode();
        return;
      }
      state.searchDebounce = window.setTimeout(function () {
        if (els.searchInput.value.trim() !== state.searchQuery) {
          runSearch(els.searchInput.value);
        }
      }, SEARCH_DEBOUNCE_MS);
    });
    els.searchInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        triggerSearchFromInput();
        els.searchInput.blur();
      } else if (event.key === "Escape") {
        event.preventDefault();
        if (els.searchInput.value) {
          clearSearch(false);
        }
        els.searchInput.blur();
      }
    });
    els.searchClear.addEventListener("click", function () {
      clearSearch(true);
    });
    els.searchMore.addEventListener("click", function () {
      renderSearchPage(false);
    });
    els.searchEmptyClear.addEventListener("click", function () {
      clearSearch(true);
    });

    els.timelineSections.addEventListener("click", function (event) {
      const button = event.target.closest("button.card");
      if (!button || !els.timelineSections.contains(button)) return;
      const entries = getTimelineEntries();
      const index = entries.findIndex(function (entry) { return entry.id === button.dataset.id; });
      if (index >= 0) openLightbox(entries, index);
    });

    els.searchGrid.addEventListener("click", function (event) {
      const button = event.target.closest("button.result-card");
      if (!button || !els.searchGrid.contains(button)) return;
      const entries = state.searchResults.map(function (item) {
        return { id: item.id, month: item.month };
      });
      const index = entries.findIndex(function (entry) { return entry.id === button.dataset.id; });
      if (index >= 0) openLightbox(entries, index);
    });

    els.lbClose.addEventListener("click", closeLightbox);
    els.lbPrev.addEventListener("click", function () { navigateLightbox(-1); });
    els.lbNext.addEventListener("click", function () { navigateLightbox(1); });
    els.lightbox.addEventListener("click", function (event) {
      if (event.target && event.target.closest && event.target.closest("[data-close]")) {
        closeLightbox();
      }
    });
    document.addEventListener("keydown", onGlobalKeydown);

    els.fatalRetry.addEventListener("click", loadManifest);
  }

  async function loadManifest() {
    els.fatalError.hidden = true;
    try {
      const response = await fetch("/index/manifest.json", { cache: "no-cache" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const manifest = await response.json();
      if (!manifest || !Array.isArray(manifest.months) || !Array.isArray(manifest.years) || !manifest.counts) {
        throw new Error("invalid manifest");
      }
      state.manifest = manifest;
      populateHero(manifest);
      populateYearSelect(manifest);
      renderTimeline();
    } catch (error) {
      console.error("Failed to load manifest", error);
      els.fatalError.hidden = false;
      els.fatalMessage.textContent = "Unable to read the archive index. Check your connection and try again.";
      els.heroSummary.textContent = "Archive index unavailable";
    }
  }

  bindEvents();
  loadManifest();
})();
