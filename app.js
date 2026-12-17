(() => {
  'use strict';

  const API_BASE = 'https://api.bgm.tv/v0';
  const TYPE_ORDER = [2, 1, 4, 3, 6];
  const TYPE_META = {
    1: { label: '书籍', color: '#8a6334' },
    2: { label: '动画', color: '#c84028' },
    3: { label: '音乐', color: '#a13a63' },
    4: { label: '游戏', color: '#356552' },
    6: { label: '三次元', color: '#3f5e83' },
  };
  const DEFAULT_TYPE = 'all';
  const TOTAL_TTL_MS = 6 * 60 * 60 * 1000;
  const R18_TOTAL_TTL_MS = 15 * 60 * 1000;
  const TOTAL_KEY_PREFIX = 'bgm-random.total.v2.';
  const TYPE_KEY = 'bgm-random.type.v1';
  const R18_KEY = 'bgm-random.include-r18.v1';
  const TOKEN_KEY = 'bgm-random.token.v1';
  const FILTERS_KEY = 'bgm-random.filters.v1';
  const RECENT_LIMIT = 30;
  const MAX_ATTEMPTS = 20;
  const REQUEST_TIMEOUT_MS = 20000;
  const SEARCH_MAX_ACCESSIBLE = 1000;
  const SEARCH_COUNT_TTL_MS = 5 * 60 * 1000;
  const FILTER_DRAW_DELAY_MS = 320;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const EARLIEST_DATE = '0001-01-01';

  const ICON = {
    external: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>',
    retry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    shuffle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.8-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/></svg>',
  };

  const SKELETON_HTML = `
    <article class="work-card is-skeleton" aria-hidden="true">
      <div class="work-card-inner">
        <div class="poster-wrap">
          <div class="poster-skeleton skeleton-block"></div>
        </div>
        <div class="work-body">
          <div class="skeleton-line" style="width: 26%; height: 11px;"></div>
          <div class="skeleton-line" style="width: 84%; height: 40px; margin-top: 20px;"></div>
          <div class="skeleton-line" style="width: 58%; height: 14px; margin-top: 12px;"></div>
          <div class="skeleton-line" style="width: 100%; height: 58px; margin-top: 28px;"></div>
          <div class="skeleton-line" style="width: 100%; height: 100px; margin-top: 22px;"></div>
          <div class="skeleton-line" style="width: 38%; height: 44px; margin-top: 28px; border-radius: 999px;"></div>
        </div>
      </div>
    </article>
  `;

  const state = {
    type: DEFAULT_TYPE,
    current: null,
    status: 'idle',
    seq: 0,
    controller: null,
    lastIntent: null,
    lastErrorCode: null,
    includeR18: false,
    token: '',
    pendingR18Enable: false,
    tags: [],
    dateFrom: '',
    dateTo: '',
  };

  const recentIds = [];
  const searchCountCache = new Map();
  const dom = {};
  let liveTimer = 0;
  let filterDrawTimer = 0;

  function cacheDom() {
    dom.drawButton = document.getElementById('draw-button');
    dom.drawLabel = dom.drawButton.querySelector('.draw-label');
    dom.typeButtons = Array.from(document.querySelectorAll('.type-pill'));
    dom.typeHint = document.getElementById('type-hint');
    dom.stage = document.getElementById('stage');
    dom.stageContent = document.getElementById('stage-content');
    dom.notice = document.getElementById('notice');
    dom.live = document.getElementById('live');
    dom.r18Toggle = document.getElementById('r18-toggle');
    dom.r18Note = document.getElementById('r18-note');
    dom.tokenSettings = document.getElementById('token-settings');
    dom.tokenSummary = document.getElementById('token-summary');
    dom.tokenInput = document.getElementById('token-input');
    dom.tokenSave = document.getElementById('token-save');
    dom.tokenClear = document.getElementById('token-clear');
    dom.tokenStatus = document.getElementById('token-status');
    dom.filterPanel = document.getElementById('filter-panel');
    dom.filterSummary = document.getElementById('filter-summary');
    dom.filterChips = document.getElementById('filter-chips');
    dom.tagInput = document.getElementById('tag-input');
    dom.tagAdd = document.getElementById('tag-add');
    dom.tagHint = document.getElementById('tag-hint');
    dom.dateFrom = document.getElementById('date-from');
    dom.dateTo = document.getElementById('date-to');
    dom.filterClear = document.getElementById('filter-clear');
    dom.filterError = document.getElementById('filter-error');
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name, className = 'icon') {
    const node = el('span', className);
    node.setAttribute('aria-hidden', 'true');
    node.innerHTML = ICON[name];
    return node;
  }

  function getTypeMeta(type) {
    return TYPE_META[type] || { label: '其他', color: '#5f584d' };
  }

  function selectType(type, { persist = true } = {}) {
    state.type = type;
    dom.typeButtons.forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.type === type));
    });
    updateTypeHint();
    if (persist) writeTypePreference(type);
  }

  function updateTypeHint() {
    dom.typeHint.textContent = state.type === 'all'
      ? (hasActiveFilters() ? '有匹配的类型等概率' : '每种类型等概率')
      : `${getTypeMeta(Number(state.type)).label}类型内随机`;
  }

  function readTypePreference() {
    try {
      const saved = localStorage.getItem(TYPE_KEY);
      return isValidType(saved) ? saved : null;
    } catch (_) {
      return null;
    }
  }

  function writeTypePreference(type) {
    try {
      localStorage.setItem(TYPE_KEY, type);
    } catch (_) {
      // A blocked localStorage should never stop the page from working.
    }
  }

  function isValidType(value) {
    return value === 'all' || TYPE_ORDER.some((type) => String(type) === value);
  }

  function parseTypeParam(value) {
    if (!isValidType(value)) return null;
    return value === 'all' ? 'all' : String(Number(value));
  }

  function parseIdParam(value) {
    if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null;
    const id = Number(value.trim());
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  function isDateString(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  }

  function totalCacheKey(type, r18Mode = state.includeR18) {
    return `${TOTAL_KEY_PREFIX}${r18Mode ? 'r18' : 'sfw'}.${type}`;
  }

  function readCachedTotal(type, r18Mode = state.includeR18) {
    try {
      const raw = localStorage.getItem(totalCacheKey(type, r18Mode));
      if (!raw) return null;
      const entry = JSON.parse(raw);
      if (
        entry
        && Number.isFinite(entry.total)
        && entry.total > 0
        && Number.isFinite(entry.savedAt)
      ) {
        return entry;
      }
    } catch (_) {
      // Ignore corrupted or unavailable cache entries.
    }
    return null;
  }

  function writeCachedTotal(type, total, r18Mode = state.includeR18) {
    try {
      localStorage.setItem(
        totalCacheKey(type, r18Mode),
        JSON.stringify({ total, savedAt: Date.now() }),
      );
    } catch (_) {
      // Ignore storage failures.
    }
  }

  function clearR18Totals() {
    for (const type of TYPE_ORDER) {
      try {
        localStorage.removeItem(`${TOTAL_KEY_PREFIX}r18.${type}`);
      } catch (_) {
        // Ignore storage failures.
      }
    }
  }

  function readR18Preference() {
    try {
      return localStorage.getItem(R18_KEY) === '1';
    } catch (_) {
      return false;
    }
  }

  function writeR18Preference(value) {
    try {
      localStorage.setItem(R18_KEY, value ? '1' : '0');
    } catch (_) {
      // Ignore storage failures.
    }
  }

  function readToken() {
    try {
      const value = localStorage.getItem(TOKEN_KEY);
      return typeof value === 'string' ? value.trim() : '';
    } catch (_) {
      return '';
    }
  }

  function persistToken(token) {
    try {
      localStorage.setItem(TOKEN_KEY, token);
      return true;
    } catch (_) {
      return false;
    }
  }

  function removePersistedToken() {
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch (_) {
      // Ignore storage failures.
    }
  }

  function readFilterPreferences() {
    const empty = { tags: [], dateFrom: '', dateTo: '' };
    try {
      const raw = localStorage.getItem(FILTERS_KEY);
      if (!raw) return empty;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return empty;

      const tags = Array.isArray(saved.tags)
        ? saved.tags
          .filter((tag) => typeof tag === 'string')
          .map((tag) => tag.trim().replace(/^#+/, '').trim())
          .filter(Boolean)
        : [];

      return {
        tags: Array.from(new Set(tags)),
        dateFrom: isDateString(saved.dateFrom) ? saved.dateFrom : '',
        dateTo: isDateString(saved.dateTo) ? saved.dateTo : '',
      };
    } catch (_) {
      return empty;
    }
  }

  function writeFilterPreferences() {
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify({
        tags: state.tags,
        dateFrom: state.dateFrom,
        dateTo: state.dateTo,
      }));
    } catch (_) {
      // Ignore storage failures.
    }
  }

  function safeImage(value) {
    if (typeof value !== 'string' || !value) return '';
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:') return '';
      if (!/^(?:[\w-]+\.)*bgm\.tv$/i.test(url.hostname)) return '';
      return url.href;
    } catch (_) {
      return '';
    }
  }

  function firstSafeImage(candidates) {
    for (const candidate of candidates) {
      const safe = safeImage(candidate);
      if (safe) return safe;
    }
    return '';
  }

  function toCount(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
  }

  function normalizeSummary(value) {
    return String(value || '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u3000/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // Keep only the fields this page actually needs. Rating, ranking, collection
  // counts and other popularity signals are deliberately dropped here so they
  // can never leak into the selection or the rendered work.
  function normalizeSubject(raw) {
    const type = Number(raw && raw.type);
    const images = raw && raw.images && typeof raw.images === 'object' ? raw.images : {};
    const rawTags = Array.isArray(raw && raw.tags) ? raw.tags : [];
    const tags = rawTags
      .map((tag) => (typeof tag === 'string' ? tag : tag && tag.name))
      .filter((tag) => typeof tag === 'string')
      .map((tag) => tag.trim())
      .filter(Boolean);

    return {
      id: Number(raw && raw.id),
      type: TYPE_META[type] ? type : 0,
      name: String((raw && raw.name) || ''),
      name_cn: String((raw && raw.name_cn) || ''),
      summary: normalizeSummary(raw && raw.summary),
      date: typeof (raw && raw.date) === 'string' ? raw.date.trim() : '',
      platform: typeof (raw && raw.platform) === 'string' ? raw.platform.trim() : '',
      volumes: toCount(raw && raw.volumes),
      eps: toCount(raw && raw.eps),
      total_episodes: toCount(raw && raw.total_episodes),
      cover: firstSafeImage([images.common, images.large, images.medium, images.small, images.grid]),
      coverLarge: firstSafeImage([images.medium, images.large, images.common]),
      tags: Array.from(new Set(tags)),
      nsfw: Boolean(raw && raw.nsfw === true),
    };
  }

  function displayTitle(subject) {
    return subject.name_cn.trim() || subject.name.trim() || '未命名作品';
  }

  function secondaryTitle(subject) {
    const cn = subject.name_cn.trim();
    const original = subject.name.trim();
    return cn && original && cn !== original ? original : '';
  }

  function currentDateString() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function isUpcoming(date) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date || '');
    if (!match) return false;
    return `${match[1]}-${match[2]}-${match[3]}` > currentDateString();
  }

  function formatDate(date) {
    if (!date) return '未知';
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const dotted = date.replace(/-/g, '.');
      return isUpcoming(date) ? `预定 ${dotted}` : dotted;
    }
    return date;
  }

  function lengthFact(subject) {
    if (subject.type === 1) {
      if (subject.volumes > 0) return { label: '卷数', value: `${subject.volumes} 卷` };
      if (subject.eps > 0) return { label: '话数', value: `${subject.eps} 话` };
      return null;
    }
    if (subject.type === 3) {
      if (subject.eps > 0) return { label: '曲目', value: `${subject.eps} 首` };
      return null;
    }
    const count = subject.eps || subject.total_episodes;
    if (count > 0) return { label: '集数', value: `${count} 集` };
    return null;
  }

  function buildFacts(subject) {
    const facts = [{ label: '日期', value: formatDate(subject.date) }];
    const meta = getTypeMeta(subject.type);
    if (subject.platform && subject.platform !== meta.label) {
      facts.push({ label: '平台', value: subject.platform });
    }
    const length = lengthFact(subject);
    if (length) facts.push(length);
    return facts;
  }

  function subjectUrl(id) {
    return `https://bgm.tv/subject/${id}`;
  }

  function randomInt(max) {
    if (!Number.isFinite(max) || max <= 0) return 0;
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
      const ceiling = 0x100000000 - (0x100000000 % max);
      const bucket = new Uint32Array(1);
      do {
        globalThis.crypto.getRandomValues(bucket);
      } while (bucket[0] >= ceiling);
      return bucket[0] % max;
    }
    return Math.floor(Math.random() * max);
  }

  function makeRequestSignal(controller) {
    return controller.signal;
  }

  function makeFetchSignal(signal) {
    if (
      typeof AbortSignal !== 'undefined'
      && typeof AbortSignal.any === 'function'
      && typeof AbortSignal.timeout === 'function'
    ) {
      return AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    }
    return signal;
  }

  function normalizeFetchError(error) {
    const normalized = new Error((error && error.message) || 'network error');
    if (error && error.name === 'AbortError') {
      normalized.name = 'AbortError';
      normalized.code = 'aborted';
      return normalized;
    }
    normalized.code = error && error.name === 'TimeoutError' ? 'timeout' : 'network';
    return normalized;
  }

  async function fetchJson(
    url,
    signal,
    {
      auth = false,
      token = state.token,
      method = 'GET',
      body,
    } = {},
  ) {
    const headers = { Accept: 'application/json' };
    if (auth && token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const requestSignal = makeFetchSignal(signal);
    let response;
    try {
      response = await fetch(url, {
        signal: requestSignal,
        method,
        body,
        headers,
      });
    } catch (error) {
      throw normalizeFetchError(error);
    }

    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.code = 'http';
      error.status = response.status;
      throw error;
    }

    try {
      return await response.json();
    } catch (error) {
      if (error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
        throw normalizeFetchError(error);
      }
      const invalid = new Error('Bangumi returned invalid JSON');
      invalid.code = 'invalid';
      throw invalid;
    }
  }

  function browseUrl(type, offset) {
    return `${API_BASE}/subjects?type=${type}&sort=date&limit=1&offset=${offset}`;
  }

  async function getTotal(type, signal, r18Mode = state.includeR18) {
    const ttl = r18Mode ? R18_TOTAL_TTL_MS : TOTAL_TTL_MS;
    const cached = readCachedTotal(type, r18Mode);
    if (cached && Date.now() - cached.savedAt < ttl) {
      return cached.total;
    }

    try {
      const page = await fetchJson(browseUrl(type, 0), signal, {
        auth: r18Mode,
      });
      const total = Number(page && page.total);
      if (!Number.isFinite(total) || total <= 0) {
        const error = new Error('Invalid total');
        error.code = 'invalid';
        throw error;
      }
      writeCachedTotal(type, total, r18Mode);
      return total;
    } catch (error) {
      if (error && error.name === 'AbortError') throw error;
      if (error && error.code === 'http' && (error.status === 401 || error.status === 403)) {
        throw error;
      }
      if (cached) return cached.total;
      throw error;
    }
  }

  function hasActiveFilters() {
    return state.tags.length > 0 || Boolean(state.dateFrom || state.dateTo);
  }

  function getActiveDateRange() {
    if (!state.dateFrom && !state.dateTo) return null;
    return {
      from: state.dateFrom || '',
      to: state.dateTo || currentDateString(),
    };
  }

  function validateDateFilters() {
    const today = currentDateString();
    if (state.dateFrom && !isDateString(state.dateFrom)) {
      return '开始日期格式不正确。';
    }
    if (state.dateTo && !isDateString(state.dateTo)) {
      return '结束日期格式不正确。';
    }
    if (state.dateFrom && state.dateFrom > today) {
      return '开始日期不能晚于今天。';
    }
    if (state.dateTo && state.dateTo > today) {
      return '结束日期不能晚于今天。';
    }
    if (state.dateFrom && state.dateTo && state.dateFrom > state.dateTo) {
      return '开始日期不能晚于结束日期。';
    }
    return '';
  }

  function searchCountKey(type, tags, dateRange, r18Mode) {
    return JSON.stringify([
      r18Mode ? 1 : 0,
      type,
      tags.slice().sort(),
      dateRange ? dateRange.from || '' : '',
      dateRange ? dateRange.to || '' : '',
    ]);
  }

  function rememberSearchTotal(type, tags, dateRange, r18Mode, total) {
    searchCountCache.set(searchCountKey(type, tags, dateRange, r18Mode), {
      total,
      savedAt: Date.now(),
    });
  }

  function buildSearchFilter(type, tags, dateRange) {
    const filter = { type: [type] };
    if (tags.length) {
      filter.tag = tags.slice();
    }
    if (dateRange) {
      const airDate = [];
      if (dateRange.from) airDate.push(`>=${dateRange.from}`);
      if (dateRange.to) airDate.push(`<=${dateRange.to}`);
      if (airDate.length) filter.air_date = airDate;
    }
    return filter;
  }

  async function searchPage(type, tags, dateRange, offset, r18Mode, signal) {
    return fetchJson(
      `${API_BASE}/search/subjects?limit=1&offset=${offset}`,
      signal,
      {
        auth: r18Mode,
        method: 'POST',
        body: JSON.stringify({
          keyword: '',
          filter: buildSearchFilter(type, tags, dateRange),
        }),
      },
    );
  }

  async function getSearchTotal(type, tags, dateRange, r18Mode, signal) {
    const key = searchCountKey(type, tags, dateRange, r18Mode);
    const cached = searchCountCache.get(key);
    if (cached && Date.now() - cached.savedAt < SEARCH_COUNT_TTL_MS) {
      return cached.total;
    }

    const page = await searchPage(type, tags, dateRange, 0, r18Mode, signal);
    const total = Number(page && page.total);
    if (!Number.isFinite(total) || total < 0) {
      const error = new Error('Invalid search total');
      error.code = 'invalid';
      throw error;
    }
    rememberSearchTotal(type, tags, dateRange, r18Mode, total);
    return total;
  }

  function randomTypeOrder() {
    const order = TYPE_ORDER.slice();
    for (let index = order.length - 1; index > 0; index -= 1) {
      const swapIndex = randomInt(index + 1);
      [order[index], order[swapIndex]] = [order[swapIndex], order[index]];
    }
    return order;
  }

  async function chooseFilteredType(tags, dateRange, r18Mode, signal) {
    if (state.type !== 'all') {
      const type = Number(state.type);
      const total = await getSearchTotal(type, tags, dateRange, r18Mode, signal);
      return total > 0 ? { type, total } : null;
    }

    for (const type of randomTypeOrder()) {
      const total = await getSearchTotal(type, tags, dateRange, r18Mode, signal);
      if (total > 0) return { type, total };
    }
    return null;
  }

  async function sampleSearchRange(type, tags, dateRange, count, r18Mode, signal) {
    let total = count;
    let fallback = null;

    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (!(total > 0)) return fallback;
      const accessible = Math.min(total, SEARCH_MAX_ACCESSIBLE);
      const offset = randomInt(accessible);
      const page = await searchPage(type, tags, dateRange, offset, r18Mode, signal);
      const pageTotal = Number(page && page.total);
      const raw = page && Array.isArray(page.data) ? page.data[0] : null;

      if (Number.isFinite(pageTotal) && pageTotal >= 0) {
        rememberSearchTotal(type, tags, dateRange, r18Mode, pageTotal);
        total = pageTotal;
      }
      if (!raw) continue;

      const subject = normalizeSubject(raw);
      if (!(subject.id > 0) || isUpcoming(subject.date)) continue;
      if (!state.includeR18 && subject.nsfw) continue;

      if (recentIds.includes(subject.id)) {
        if (total <= RECENT_LIMIT) return subject;
        if (!fallback) fallback = subject;
        continue;
      }
      return subject;
    }

    return fallback;
  }

  function formatIsoDate(timestamp) {
    return new Date(timestamp).toISOString().slice(0, 10);
  }

  async function sampleDeepSearch(type, tags, r18Mode, signal, range, count) {
    let low = Date.parse(`${range.from}T00:00:00Z`);
    let high = Date.parse(`${range.to}T00:00:00Z`);
    let total = count;

    if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) return null;

    while (total > SEARCH_MAX_ACCESSIBLE && low < high) {
      const midpoint = low + Math.floor((high - low) / DAY_MS / 2) * DAY_MS;
      const leftRange = { from: formatIsoDate(low), to: formatIsoDate(midpoint) };
      const leftCount = await getSearchTotal(type, tags, leftRange, r18Mode, signal);
      const rightCount = Math.max(0, total - leftCount);
      const sum = leftCount + rightCount;
      if (!(sum > 0)) return null;

      if (randomInt(sum) < leftCount) {
        high = midpoint;
        total = leftCount;
      } else {
        low = midpoint + DAY_MS;
        total = rightCount;
      }
    }

    return sampleSearchRange(
      type,
      tags,
      { from: formatIsoDate(low), to: formatIsoDate(high) },
      total,
      r18Mode,
      signal,
    );
  }

  async function pickFilteredSubject(signal) {
    const r18Mode = state.includeR18;
    const tags = state.tags.slice();
    const activeRange = getActiveDateRange();
    const today = currentDateString();

    for (let round = 0; round < 4; round += 1) {
      const chosen = await chooseFilteredType(tags, activeRange, r18Mode, signal);
      if (!chosen) {
        const error = new Error('No subject matches the selected filters');
        error.code = 'no_match';
        throw error;
      }

      let subject = null;
      if (!activeRange && chosen.total > SEARCH_MAX_ACCESSIBLE) {
        const deepRange = { from: EARLIEST_DATE, to: today };
        const datedTotal = await getSearchTotal(
          chosen.type,
          tags,
          deepRange,
          r18Mode,
          signal,
        );
        if (datedTotal > 0) {
          subject = datedTotal > SEARCH_MAX_ACCESSIBLE
            ? await sampleDeepSearch(
              chosen.type,
              tags,
              r18Mode,
              signal,
              deepRange,
              datedTotal,
            )
            : await sampleSearchRange(
              chosen.type,
              tags,
              deepRange,
              datedTotal,
              r18Mode,
              signal,
            );
        }
      } else if (chosen.total > 0) {
        if (chosen.total > SEARCH_MAX_ACCESSIBLE) {
          const range = {
            from: (activeRange && activeRange.from) || EARLIEST_DATE,
            to: (activeRange && activeRange.to) || today,
          };
          subject = await sampleDeepSearch(
            chosen.type,
            tags,
            r18Mode,
            signal,
            range,
            chosen.total,
          );
        } else {
          subject = await sampleSearchRange(
            chosen.type,
            tags,
            activeRange,
            chosen.total,
            r18Mode,
            signal,
          );
        }
      }

      if (subject) return subject;
    }
    return null;
  }

  async function pickRandomSubject(signal) {
    if (hasActiveFilters()) {
      const filteredSubject = await pickFilteredSubject(signal);
      if (filteredSubject) return filteredSubject;
      const error = new Error('No suitable filtered subject found');
      error.code = 'no_candidate';
      throw error;
    }

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const r18Mode = state.includeR18;
      const type = state.type === 'all'
        ? TYPE_ORDER[randomInt(TYPE_ORDER.length)]
        : Number(state.type);
      const total = await getTotal(type, signal, r18Mode);
      if (!(total > 0)) continue;

      const offset = randomInt(total);
      const page = await fetchJson(browseUrl(type, offset), signal, {
        auth: r18Mode,
      });
      const raw = page && Array.isArray(page.data) ? page.data[0] : null;

      if (!raw) {
        const latestTotal = Number(page && page.total);
        if (Number.isFinite(latestTotal) && latestTotal > 0) {
          writeCachedTotal(type, latestTotal, r18Mode);
        }
        continue;
      }

      const subject = normalizeSubject(raw);
      if (!(subject.id > 0) || isUpcoming(subject.date)) continue;
      if (!state.includeR18 && subject.nsfw) continue;
      if (recentIds.includes(subject.id)) continue;
      return subject;
    }

    const error = new Error('No suitable subject found');
    error.code = 'no_candidate';
    throw error;
  }

  function rememberId(id) {
    if (recentIds.includes(id)) return;
    recentIds.push(id);
    if (recentIds.length > RECENT_LIMIT) recentIds.shift();
  }

  async function fetchSubjectById(id, signal) {
    const raw = await fetchJson(`${API_BASE}/subjects/${id}`, signal, {
      auth: state.includeR18,
    });
    if (raw && raw.nsfw === true && !state.includeR18) {
      const error = new Error('NSFW subject');
      error.code = 'nsfw';
      throw error;
    }
    const subject = normalizeSubject(raw);
    if (!(subject.id > 0) || subject.id !== id) {
      const error = new Error('Unexpected subject');
      error.code = 'invalid';
      throw error;
    }
    return subject;
  }

  function beginRequest(intent) {
    if (state.controller) state.controller.abort();
    const controller = new AbortController();
    state.seq += 1;
    state.controller = controller;
    state.status = 'loading';
    state.lastIntent = intent;
    state.lastErrorCode = null;
    hideNotice();
    setBusy(true);
    if (state.current) {
      setCardLoading(true);
    } else {
      renderSkeleton();
    }
    announce('正在抽取一部作品');
    return { seq: state.seq, signal: makeRequestSignal(controller) };
  }

  async function draw({ reveal = false } = {}) {
    cancelScheduledFilterDraw();
    const dateProblem = validateDateFilters();
    if (dateProblem) {
      showFilterError(dateProblem);
      return;
    }
    hideFilterError();

    const request = beginRequest({ kind: 'draw' });
    try {
      const subject = await pickRandomSubject(request.signal);
      if (request.seq !== state.seq) return;
      acceptSubject(subject, { reveal });
    } catch (error) {
      if (request.seq !== state.seq) return;
      handleError(error, { kind: 'draw' });
    } finally {
      if (request.seq === state.seq) setBusy(false);
    }
  }

  async function loadById(id, { reveal = false } = {}) {
    const request = beginRequest({ kind: 'id', id });
    try {
      const subject = await fetchSubjectById(id, request.signal);
      if (request.seq !== state.seq) return;
      acceptSubject(subject, { reveal });
    } catch (error) {
      if (request.seq !== state.seq) return;
      handleError(error, { kind: 'id', id });
    } finally {
      if (request.seq === state.seq) setBusy(false);
    }
  }

  function acceptSubject(subject, { reveal = false } = {}) {
    state.current = subject;
    state.status = 'ready';
    state.lastErrorCode = null;
    rememberId(subject.id);
    renderCard(subject);
    syncUrl();
    hideNotice();
    if (reveal) revealStage();
    announce(`已抽到《${displayTitle(subject)}》。`);
  }

  function retry() {
    const intent = state.lastIntent;
    if (intent && intent.kind === 'id' && intent.id) {
      loadById(intent.id, { reveal: true });
      return;
    }
    draw({ reveal: true });
  }

  function describeError(error) {
    if (error && error.code === 'nsfw') {
      return {
        title: '这个条目属于 R18 目录。',
        message: '在左侧开启「R18 目录」后再试一次。',
        retryable: true,
      };
    }
    if (error && (error.code === 'network' || error.code === 'timeout')) {
      const timedOut = error.code === 'timeout';
      return {
        title: timedOut ? 'Bangumi 响应有点慢。' : '没有连上 Bangumi。',
        message: timedOut
          ? '等了很久还没有结果。检查网络或代理后再试一次。'
          : '检查网络或代理后再试一次。',
        retryable: true,
      };
    }
    if (error && error.code === 'http') {
      if (error.status === 401 || error.status === 403) {
        return {
          title: '访问令牌不可用。',
          message: '令牌可能无效或已过期，或者账号没有 R18 权限。请在「R18 目录」下更新令牌；也可以关闭 R18 目录继续浏览。',
          retryable: true,
          authError: true,
        };
      }
      if (error.status === 404) {
        return {
          title: '这部作品找不到了。',
          message: '条目可能已被删除、编号有误；如果它是 R18 条目，请先开启 R18 目录。',
          retryable: false,
        };
      }
      if (error.status === 429) {
        return {
          title: 'Bangumi 暂时歇了一会儿。',
          message: '请求有点频繁，等几秒再试。',
          retryable: true,
        };
      }
      if (error.status >= 500) {
        return {
          title: 'Bangumi 现在有点忙。',
          message: '稍后再试一次。',
          retryable: true,
        };
      }
      return {
        title: '这个请求没有成功。',
        message: '链接里的参数可能不对。',
        retryable: false,
      };
    }
    if (error && error.code === 'no_match') {
      return {
        title: '没有符合条件的作品。',
        message: '试试减少标签、放宽日期范围，或换一个类型。',
        retryable: false,
        filterError: true,
      };
    }
    if (error && error.code === 'no_candidate') {
      return {
        title: '这次没有抽到合适的作品。',
        message: '连续几次都遇到了被跳过的条目。换个类型，或者再试一次。',
        retryable: true,
      };
    }
    if (error && error.code === 'invalid') {
      return {
        title: 'Bangumi 返回了意外的内容。',
        message: '稍后再试一次。',
        retryable: true,
      };
    }
    return {
      title: '出了点小问题。',
      message: '再试一次看看。',
      retryable: true,
    };
  }

  function handleError(error, intent) {
    const info = describeError(error);
    state.status = 'error';
    state.lastErrorCode = error && error.code ? error.code : null;
    if (error && error.code === 'no_match') {
      state.current = null;
      syncUrl();
      renderError(info, intent);
      announce(`${info.title}${info.message}`);
      return;
    }
    if (state.current) {
      setCardLoading(false);
      showNotice(info.message, info.retryable);
      announce(`${info.title}${info.message}`);
      return;
    }
    renderError(info, intent);
    announce(`${info.title}${info.message}`);
  }

  function showNotice(message, retryable) {
    dom.notice.replaceChildren(el('span', '', message));
    if (retryable) {
      const button = el('button', '', '重试');
      button.type = 'button';
      button.dataset.action = 'retry';
      dom.notice.append(button);
    }
    dom.notice.hidden = false;
  }

  function hideNotice() {
    dom.notice.hidden = true;
    dom.notice.replaceChildren();
  }

  function announce(message) {
    window.clearTimeout(liveTimer);
    dom.live.textContent = '';
    liveTimer = window.setTimeout(() => {
      dom.live.textContent = message;
    }, 40);
  }

  function revealStage() {
    if (!window.matchMedia('(max-width: 980px)').matches) return;
    const rect = dom.stage.getBoundingClientRect();
    if (rect.top < 72 || rect.top > window.innerHeight * 0.58) {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      dom.stage.scrollIntoView({
        behavior: reduceMotion ? 'auto' : 'smooth',
        block: 'start',
      });
    }
  }

  function syncUrl() {
    const url = new URL(window.location.href);
    url.searchParams.set('type', state.type);
    if (state.current) {
      url.searchParams.set('id', String(state.current.id));
    } else {
      url.searchParams.delete('id');
    }
    try {
      window.history.replaceState(null, '', url);
    } catch (_) {
      // Some file:// environments disallow history updates; the page still works.
    }
  }

  function setBusy(busy) {
    dom.drawButton.disabled = busy;
    dom.drawButton.classList.toggle('is-loading', busy);
    dom.drawLabel.textContent = busy
      ? '正在抽…'
      : (state.current ? '再抽一部' : '抽一部');
    dom.stageContent.setAttribute('aria-busy', String(busy));
  }

  function setCardLoading(loading) {
    const card = dom.stageContent.querySelector('.work-card');
    if (!card || card.classList.contains('is-skeleton')) return;
    card.classList.toggle('is-loading', loading);
    card.inert = loading;
  }

  function renderSkeleton() {
    dom.stageContent.innerHTML = SKELETON_HTML;
  }

  function renderError(info, intent) {
    const card = el('article', 'work-card error-card');
    card.setAttribute('aria-labelledby', 'error-title');
    const body = el('div', 'error-body');
    const kicker = el('p', 'error-kicker', 'NO PICK');
    const title = el('h2', '', info.title);
    title.id = 'error-title';
    const message = el('p', 'error-message', info.message);
    const actions = el('div', 'error-actions');

    if (info.retryable) {
      const retryButton = el('button', 'open-button');
      retryButton.type = 'button';
      retryButton.dataset.action = 'retry';
      retryButton.append(el('span', '', '再试一次'), icon('retry'));
      actions.append(retryButton);
    }

    if (info.authError) {
      const disableButton = el('button', 'ghost-button');
      disableButton.type = 'button';
      disableButton.dataset.action = 'disable-r18-draw';
      disableButton.append(icon('shuffle'), el('span', '', '关闭 R18 并随机抽一部'));
      actions.append(disableButton);
    } else if (info.filterError) {
      const clearButton = el('button', 'ghost-button');
      clearButton.type = 'button';
      clearButton.dataset.action = 'clear-filter-draw';
      clearButton.append(icon('shuffle'), el('span', '', '清空筛选并随机抽一部'));
      actions.append(clearButton);
    } else if ((info.retryable && intent && intent.kind === 'id') || !info.retryable) {
      const drawButton = el('button', 'ghost-button');
      drawButton.type = 'button';
      drawButton.dataset.action = 'draw';
      drawButton.append(icon('shuffle'), el('span', '', '随机抽一部'));
      actions.append(drawButton);
    }

    body.append(kicker, title, message, actions);
    card.append(body);
    dom.stageContent.replaceChildren(card);
  }

  function createPoster(subject, title, meta) {
    const posterWrap = el('div', 'poster-wrap');
    const posterLink = el('a', 'poster-link');
    posterLink.href = subjectUrl(subject.id);
    posterLink.target = '_blank';
    posterLink.rel = 'noopener noreferrer';
    posterLink.setAttribute('aria-label', `在 Bangumi 打开《${title}》（新标签页）`);

    const cover = subject.cover;
    const fallback = el('div', 'poster-fallback');
    fallback.setAttribute('aria-hidden', 'true');

    const glyph = Array.from(title)[0] || '?';
    fallback.append(
      el('span', 'fallback-top', `BANGUMI / ${meta.label}`),
      el('span', 'fallback-glyph', glyph.toUpperCase()),
      el('span', 'fallback-title', title),
    );

    let image = null;
    let label = null;
    if (cover) {
      image = el('img', 'poster-image');
      image.alt = '';
      image.decoding = 'async';
      image.loading = 'eager';

      label = el('span', 'poster-label', 'RANDOM PICK');
      label.setAttribute('aria-hidden', 'true');
      label.hidden = true;
      image.addEventListener('load', () => {
        label.hidden = false;
      }, { once: true });
      image.addEventListener('error', () => {
        image.hidden = true;
      }, { once: true });

      if (subject.coverLarge && subject.coverLarge !== cover) {
        image.srcset = `${cover} 400w, ${subject.coverLarge} 800w`;
        image.sizes = '(max-width: 700px) 270px, (max-width: 980px) 260px, 250px';
      }
      image.src = cover;
    }

    if (image) posterLink.append(image);
    posterLink.append(fallback);
    if (label) posterLink.append(label);
    posterWrap.append(posterLink);
    return posterWrap;
  }

  function createSummarySection(subject) {
    const section = el('section', 'summary-section');
    section.append(el('h3', 'section-label', '简介'));

    if (!subject.summary) {
      section.append(el('p', 'summary-empty', '暂无简介，直接去 Bangumi 看看吧。'));
      return section;
    }

    const wrap = el('div', 'summary-wrap');
    const text = el('p', 'summary-text', subject.summary);
    text.id = 'summary-text';
    wrap.append(text);

    const toggle = el('button', 'summary-toggle', '展开简介');
    toggle.type = 'button';
    toggle.dataset.action = 'toggle-summary';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'summary-text');
    toggle.hidden = true;

    section.append(wrap, toggle);
    return section;
  }

  function buildCard(subject) {
    const meta = getTypeMeta(subject.type);
    const title = displayTitle(subject);
    const secondary = secondaryTitle(subject);
    const facts = buildFacts(subject);

    const card = el('article', 'work-card is-enter');
    card.style.setProperty('--type-color', meta.color);
    card.setAttribute('aria-labelledby', 'work-title');

    const inner = el('div', 'work-card-inner');
    inner.append(createPoster(subject, title, meta));

    const body = el('div', 'work-body');

    const head = el('div', 'work-head');
    const headLeft = el('div', 'work-head-left');
    const badge = el('span', 'subject-badge');
    const badgeDot = el('i', 'type-dot');
    badgeDot.setAttribute('aria-hidden', 'true');
    badge.append(badgeDot, document.createTextNode(meta.label));
    headLeft.append(badge);
    if (subject.nsfw) {
      headLeft.append(el('span', 'r18-flag', 'R18'));
    }
    head.append(headLeft, el('span', 'work-id', `BANGUMI #${subject.id}`));
    body.append(head);

    const heading = el('h2', 'work-title', title);
    heading.id = 'work-title';
    body.append(heading);

    if (secondary) {
      body.append(el('p', 'work-original', secondary));
    }

    const factsList = el('dl', 'facts');
    facts.forEach((fact) => {
      const item = el('div', 'fact');
      item.append(el('dt', '', fact.label), el('dd', '', fact.value));
      factsList.append(item);
    });
    body.append(factsList);

    if (subject.tags.length) {
      const tagList = el('ul', 'tag-list');
      tagList.setAttribute('aria-label', '作品标签');
      const shown = subject.tags.slice(0, 6);
      shown.forEach((tag) => {
        tagList.append(el('li', 'tag', `#${tag}`));
      });
      if (subject.tags.length > shown.length) {
        tagList.append(el('li', 'tag tag-more', `+${subject.tags.length - shown.length}`));
      }
      body.append(tagList);
    }

    body.append(createSummarySection(subject));

    const actions = el('div', 'work-actions');
    const openLink = el('a', 'open-button');
    openLink.href = subjectUrl(subject.id);
    openLink.target = '_blank';
    openLink.rel = 'noopener noreferrer';
    openLink.setAttribute('aria-label', `在 Bangumi 打开《${title}》（新标签页）`);
    openLink.append(el('span', '', '在 Bangumi 打开'), icon('external'));

    const againButton = el('button', 'ghost-button mobile-only');
    againButton.type = 'button';
    againButton.dataset.action = 'draw';
    againButton.append(icon('shuffle'), el('span', '', '再抽一部'));

    actions.append(openLink, againButton);
    body.append(actions);
    inner.append(body);

    const overlay = el('div', 'loading-overlay');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.append(el('span', 'loader'), el('span', '', '正在翻找下一部…'));

    card.append(inner, overlay);
    return card;
  }

  function renderCard(subject) {
    const card = buildCard(subject);
    dom.stageContent.replaceChildren(card);
    setupSummary(card);
  }

  function setupSummary(card) {
    const wrap = card.querySelector('.summary-wrap');
    const toggle = card.querySelector('.summary-toggle');
    if (!wrap || !toggle) return;

    const lineHeight = Number.parseFloat(window.getComputedStyle(wrap).lineHeight) || 27;
    const collapsedHeight = lineHeight * 4;
    if (wrap.scrollHeight > collapsedHeight + 2) {
      wrap.classList.add('is-collapsed');
      toggle.hidden = false;
    }
  }

  function toggleSummary(button) {
    const section = button.closest('.summary-section');
    if (!section) return;
    const wrap = section.querySelector('.summary-wrap');
    if (!wrap) return;
    const expanded = button.getAttribute('aria-expanded') === 'true';
    wrap.classList.toggle('is-collapsed', expanded);
    button.setAttribute('aria-expanded', String(!expanded));
    button.textContent = expanded ? '展开简介' : '收起简介';
  }

  function normalizeTagName(value) {
    return String(value).trim().replace(/^#+/, '').trim();
  }

  function updateFilterUi() {
    dom.filterChips.replaceChildren();
    state.tags.forEach((tag) => {
      const chip = el('span', 'filter-chip');
      const text = el('span', 'filter-chip-text', `#${tag}`);
      text.title = tag;
      const remove = el('button', 'filter-chip-remove', '×');
      remove.type = 'button';
      remove.dataset.removeTag = tag;
      remove.setAttribute('aria-label', `移除标签 ${tag}`);
      chip.append(text, remove);
      dom.filterChips.append(chip);
    });
    dom.filterChips.hidden = state.tags.length === 0;

    const parts = [];
    if (state.tags.length) parts.push(`${state.tags.length} 个标签`);
    if (state.dateFrom || state.dateTo) parts.push('日期');
    dom.filterSummary.textContent = parts.length
      ? `筛选：${parts.join(' · ')}`
      : '标签 / 日期筛选';
    dom.filterPanel.classList.toggle('is-active', parts.length > 0);
    updateTypeHint();
  }

  function addTagsFromText(text) {
    const pieces = String(text || '')
      .split(/[,，]/)
      .map(normalizeTagName)
      .filter(Boolean);
    let changed = false;
    for (const tag of pieces) {
      if (!state.tags.includes(tag)) {
        state.tags.push(tag);
        changed = true;
      }
    }
    if (changed) {
      writeFilterPreferences();
      updateFilterUi();
    }
    return changed;
  }

  function commitTagDraft() {
    const value = dom.tagInput.value;
    if (!value) return false;
    const changed = addTagsFromText(value);
    dom.tagInput.value = '';
    return changed;
  }

  function hideFilterError() {
    dom.filterError.textContent = '';
    dom.filterError.hidden = true;
  }

  function showFilterError(message) {
    dom.filterError.textContent = message;
    dom.filterError.hidden = false;
    dom.filterPanel.open = true;
    announce(message);
  }

  function scheduleFilterDraw() {
    window.clearTimeout(filterDrawTimer);
    filterDrawTimer = window.setTimeout(() => {
      filterDrawTimer = 0;
      draw({ reveal: false });
    }, FILTER_DRAW_DELAY_MS);
  }

  function cancelScheduledFilterDraw() {
    window.clearTimeout(filterDrawTimer);
    filterDrawTimer = 0;
  }

  function applyFilterChange() {
    const problem = validateDateFilters();
    if (problem) {
      showFilterError(problem);
      return;
    }
    hideFilterError();
    scheduleFilterDraw();
  }

  function handleTagAdd() {
    const changed = addTagsFromText(dom.tagInput.value);
    dom.tagInput.value = '';
    if (changed) applyFilterChange();
  }

  function handleTagKeydown(event) {
    if (event.isComposing) return;
    if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
      event.preventDefault();
      handleTagAdd();
    }
  }

  function handleTagRemove(event) {
    const button = event.target instanceof Element
      ? event.target.closest('[data-remove-tag]')
      : null;
    if (!button) return;
    state.tags = state.tags.filter((tag) => tag !== button.dataset.removeTag);
    writeFilterPreferences();
    updateFilterUi();
    applyFilterChange();
  }

  function handleDateChange() {
    state.dateFrom = dom.dateFrom.value;
    state.dateTo = dom.dateTo.value;
    writeFilterPreferences();
    updateFilterUi();
    applyFilterChange();
  }

  function clearFilters({ redraw = true, reveal = true } = {}) {
    state.tags = [];
    state.dateFrom = '';
    state.dateTo = '';
    dom.tagInput.value = '';
    dom.dateFrom.value = '';
    dom.dateTo.value = '';
    writeFilterPreferences();
    updateFilterUi();
    hideFilterError();
    if (redraw) draw({ reveal });
  }

  function handleFilterClear() {
    clearFilters({ redraw: true, reveal: true });
  }

  function updateR18Ui() {
    const hasToken = Boolean(state.token);
    dom.r18Toggle.checked = state.includeR18;
    dom.r18Toggle.setAttribute('aria-checked', String(state.includeR18));
    dom.r18Note.textContent = !hasToken
      ? '需先设置访问令牌'
      : (state.includeR18 ? '已开启，随机池包含 R18' : '默认关闭，开启后加入随机池');
    dom.tokenSummary.textContent = hasToken
      ? '访问令牌已设置（点击修改）'
      : '设置访问令牌';
    dom.tokenClear.hidden = !hasToken;
    dom.tokenInput.placeholder = hasToken
      ? '输入新令牌可替换'
      : '粘贴 Bangumi 访问令牌';
  }

  function setTokenStatus(message, kind = '') {
    dom.tokenStatus.textContent = message;
    dom.tokenStatus.className = kind ? `token-status is-${kind}` : 'token-status';
  }

  function setTokenBusy(busy) {
    dom.tokenInput.disabled = busy;
    dom.tokenSave.disabled = busy;
    dom.tokenClear.disabled = busy;
    dom.tokenSave.textContent = busy ? '验证中…' : '保存';
  }

  function openTokenPanel(message) {
    dom.tokenSettings.open = true;
    if (message) setTokenStatus(message, 'error');
    window.setTimeout(() => {
      if (!dom.tokenInput.disabled) dom.tokenInput.focus();
    }, 0);
  }

  function handleR18Toggle() {
    const wantsOn = dom.r18Toggle.checked;
    if (wantsOn && !state.token) {
      dom.r18Toggle.checked = false;
      dom.r18Toggle.setAttribute('aria-checked', 'false');
      state.pendingR18Enable = true;
      openTokenPanel('需要先保存访问令牌，才能开启 R18 目录。');
      return;
    }

    state.pendingR18Enable = false;
    state.includeR18 = wantsOn;
    writeR18Preference(wantsOn);
    searchCountCache.clear();
    updateR18Ui();

    if (!wantsOn) {
      if (state.current && state.current.nsfw) {
        state.current = null;
        syncUrl();
        draw({ reveal: true });
      }
      return;
    }

    if (
      state.status === 'error'
      && !state.current
      && state.lastIntent
      && state.lastIntent.kind === 'id'
      && state.lastIntent.id
    ) {
      loadById(state.lastIntent.id, { reveal: true });
    }
  }

  async function handleTokenSave() {
    if (dom.tokenSave.disabled) return;
    const token = dom.tokenInput.value.trim().replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      setTokenStatus('请先粘贴访问令牌。', 'error');
      dom.tokenInput.focus();
      return;
    }

    setTokenBusy(true);
    setTokenStatus('正在验证令牌…', '');
    const controller = new AbortController();
    try {
      await fetchJson(`${API_BASE}/me`, makeRequestSignal(controller), {
        auth: true,
        token,
      });
    } catch (error) {
      if (error && error.code === 'http' && (error.status === 401 || error.status === 403)) {
        setTokenStatus('令牌无效、已过期，或账号没有相应权限；令牌没有保存。', 'error');
      } else if (error && (error.code === 'network' || error.code === 'timeout')) {
        setTokenStatus('连不上 Bangumi，令牌没有保存。检查网络或代理后再试。', 'error');
      } else {
        setTokenStatus('验证失败，令牌没有保存。', 'error');
      }
      setTokenBusy(false);
      return;
    }

    const pendingEnable = state.pendingR18Enable;
    state.token = token;
    const persisted = persistToken(token);
    clearR18Totals();
    searchCountCache.clear();
    dom.tokenInput.value = '';

    if (pendingEnable) {
      state.includeR18 = true;
      state.pendingR18Enable = false;
      writeR18Preference(true);
      updateR18Ui();
      setTokenStatus(
        persisted
          ? '令牌已验证，R18 目录已开启。'
          : '令牌已验证，R18 目录已开启；但令牌无法保存到本地浏览器。',
        persisted ? 'ok' : 'error',
      );
      dom.tokenSettings.open = false;
      if (
        state.status === 'error'
        && !state.current
        && state.lastIntent
        && state.lastIntent.kind === 'id'
        && state.lastIntent.id
      ) {
        loadById(state.lastIntent.id, { reveal: true });
      }
    } else {
      updateR18Ui();
      setTokenStatus(
        persisted
          ? '令牌已验证并保存。'
          : '令牌已验证，但无法保存到本地浏览器。',
        persisted ? 'ok' : 'error',
      );
    }
    setTokenBusy(false);
  }

  function handleTokenClear() {
    const hadToken = Boolean(state.token);
    const wasR18 = state.includeR18;
    state.token = '';
    state.includeR18 = false;
    state.pendingR18Enable = false;
    removePersistedToken();
    writeR18Preference(false);
    clearR18Totals();
    searchCountCache.clear();
    dom.tokenInput.value = '';
    updateR18Ui();
    setTokenStatus(
      hadToken ? '令牌已清除，R18 目录已关闭。' : '当前没有保存的令牌。',
      'ok',
    );
    if (wasR18 && state.current && state.current.nsfw) {
      state.current = null;
      syncUrl();
      draw({ reveal: true });
    }
  }

  function handleStageAction(event) {
    const target = event.target instanceof Element
      ? event.target.closest('[data-action]')
      : null;
    if (!target) return;

    const action = target.dataset.action;
    if (action === 'draw') {
      commitTagDraft();
      draw({ reveal: true });
    } else if (action === 'retry') {
      commitTagDraft();
      retry();
    } else if (action === 'disable-r18-draw') {
      commitTagDraft();
      state.pendingR18Enable = false;
      state.includeR18 = false;
      writeR18Preference(false);
      searchCountCache.clear();
      updateR18Ui();
      draw({ reveal: true });
    } else if (action === 'clear-filter-draw') {
      clearFilters({ redraw: true, reveal: true });
    } else if (action === 'toggle-summary') {
      toggleSummary(target);
    }
  }

  function handleKeydown(event) {
    if (
      event.defaultPrevented
      || event.repeat
      || event.metaKey
      || event.ctrlKey
      || event.altKey
      || state.status === 'loading'
    ) {
      return;
    }

    const target = event.target;
    if (target instanceof Element && target.closest('button, a, input, textarea, select, summary, [contenteditable="true"]')) {
      return;
    }

    const key = event.key;
    if (key === ' ' || key === 'Spacebar' || key === 'ArrowRight' || key === 'r' || key === 'R') {
      event.preventDefault();
      commitTagDraft();
      draw({ reveal: true });
    }
  }

  function bindEvents() {
    dom.drawButton.addEventListener('click', () => {
      commitTagDraft();
      draw({ reveal: true });
    });

    dom.typeButtons.forEach((button) => {
      button.addEventListener('click', () => {
        const type = button.dataset.type;
        const tagChanged = commitTagDraft();
        if (type === state.type) {
          if (tagChanged) draw({ reveal: true });
          return;
        }
        selectType(type);
        draw({ reveal: true });
      });
    });

    dom.r18Toggle.addEventListener('change', handleR18Toggle);
    dom.tokenSave.addEventListener('click', handleTokenSave);
    dom.tokenClear.addEventListener('click', handleTokenClear);
    dom.tokenInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        handleTokenSave();
      }
    });

    dom.tagInput.addEventListener('keydown', handleTagKeydown);
    dom.tagAdd.addEventListener('click', handleTagAdd);
    dom.filterChips.addEventListener('click', handleTagRemove);
    dom.dateFrom.addEventListener('change', handleDateChange);
    dom.dateTo.addEventListener('change', handleDateChange);
    dom.filterClear.addEventListener('click', handleFilterClear);

    dom.stage.addEventListener('click', handleStageAction);
    document.addEventListener('keydown', handleKeydown);
  }

  function init() {
    cacheDom();
    bindEvents();

    state.token = readToken();
    const storedR18 = readR18Preference();
    state.includeR18 = storedR18 && Boolean(state.token);
    if (storedR18 && !state.token) writeR18Preference(false);
    updateR18Ui();

    const today = currentDateString();
    dom.dateFrom.max = today;
    dom.dateTo.max = today;

    const storedFilters = readFilterPreferences();
    state.tags = storedFilters.tags;
    state.dateFrom = storedFilters.dateFrom;
    state.dateTo = storedFilters.dateTo;
    if (validateDateFilters()) {
      state.dateFrom = '';
      state.dateTo = '';
      writeFilterPreferences();
    }
    dom.tagInput.value = '';
    dom.dateFrom.value = state.dateFrom;
    dom.dateTo.value = state.dateTo;
    updateFilterUi();

    const params = new URLSearchParams(window.location.search);
    const urlType = parseTypeParam(params.get('type'));
    const initialType = urlType || readTypePreference() || DEFAULT_TYPE;
    selectType(initialType, { persist: false });

    const id = parseIdParam(params.get('id'));
    if (id) {
      loadById(id, { reveal: false });
    } else {
      draw({ reveal: false });
    }
  }

  init();
})();
