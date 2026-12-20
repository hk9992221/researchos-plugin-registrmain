import './main.js';

const repo = window.assetRepo;
const { rpc: request, clip, labels, confirm: confirmHost } = repo;
const bridge = window.pluginBridge;
const state = {
  projectId: null,
  fileAccess: true,
  fileWatch: true,
  ctx: null,
  cfg: null,
  folders: [],
  head: { files: {} },
  pending: [],
  index: [],
  databases: [],
  blobStats: null,
  detail: null,
  report: null,
  results: null,
  tab: 'overview',
  busy: false,
  notice: '',
  level: 'info',
  treeFilter: '',
  treeOpen: new Set(),
  treeReady: false,
  page: 1,
  visible: 60
};
let generation = 0,
  refreshId = 0,
  scanning,
  eventTimer,
  stageWrites = Promise.resolve();
const drafts = new Map();
const scrolls = new Map();
function draft() {
  const key = JSON.stringify([state.projectId, state.cfg?.dirId]);
  if (!drafts.has(key)) {
    const [start, end] = repo.lastWeek();
    drafts.set(key, {
      message: '',
      tag: '',
      linkId: '',
      linkType: 'note',
      start,
      end,
      query: '',
      type: '',
      from: '',
      to: '',
      days: '90'
    });
  }
  return drafts.get(key);
}
function notice(message, level = 'info') {
  state.notice = message;
  state.level = level;
  render();
}
function progress(label) {
  state.busyLabel = label;
  const current = document.querySelector('.ar-busy');
  if (current) current.textContent = label;
}
async function perform(label, task) {
  if (state.busy) return;
  const current = generation;
  state.busy = true;
  state.busyLabel = label;
  state.notice = '';
  render();
  try {
    return await task();
  } catch (error) {
    if (current === generation) notice(error.message || String(error), 'error');
  } finally {
    if (current === generation) {
      state.busy = false;
      await refresh();
    }
  }
}
const action = (label, fn) => () => perform(label, fn);
function resetView() {
  state.detail = state.results = state.report = null;
  state.treeFilter = state.notice = '';
  state.treeOpen = new Set();
  state.treeReady = false;
  scrolls.clear();
  state.tab = 'overview';
  state.page = 1;
  state.visible = 60;
}

async function loadDatabases(projectId) {
  try {
    const res = await request('databases.list', { projectId });
    if (state.projectId === projectId) {
      state.databases = [res, res?.databases, res?.items].find(Array.isArray) || [];
    }
  } catch (error) {
    if (state.projectId === projectId) notice('无法读取多维表：' + error.message, 'warning');
  }
}
async function refresh(passive = false) {
  if (!state.projectId) return;
  const id = ++refreshId;
  const projectId = state.projectId;
  try {
    const settings = await repo.config(projectId);
    const ctx = repo.context(projectId, settings);
    const data = await repo.read(ctx);
    if (id !== refreshId || projectId !== state.projectId) return;
    const switched = state.ctx && ctx.dirId !== state.ctx.dirId;
    if (switched) resetView();
    const same =
      !switched &&
      state.ctx &&
      state.revision === data.revision &&
      JSON.stringify(settings.folders) === JSON.stringify(state.folders);
    if (passive && same && data.revision) return;
    if (!same && state.results) state.results = null;
    Object.assign(state, {
      ctx,
      cfg: ctx.cfg,
      folders: settings.folders,
      head: data.head,
      pending: data.pending,
      index: data.index,
      revision: data.revision
    });
    if (state.detail && !data.index.some((m) => m.id === state.detail.id)) state.detail = null;
    if (!passive || !same) {
      const stats = state.fileAccess && ctx.dirId ? await request('blobs.stats').catch(() => null) : null;
      if (id !== refreshId) return;
      state.blobStats = stats;
    }
    render();
  } catch (error) {
    if (id === refreshId) notice('加载失败：' + error.message, 'error');
  }
}
async function switchProject(projectId) {
  if (projectId === state.projectId) return;
  cancelScan();
  generation++;
  refreshId++;
  state.projectId = projectId;
  state.ctx = state.cfg = null;
  state.databases = [];
  state.index = [];
  state.pending = [];
  state.busy = false;
  resetView();
  render();
  if (!projectId) return;
  if (state.fileAccess) await loadDatabases(projectId);
  if (projectId === state.projectId) await refresh();
}

async function selectDirectory(dirId) {
  const projectId = state.projectId;
  await stageWrites;
  await repo.settingsChange(projectId, (settings) => {
    if (!settings.folders.some((f) => f.dirId === dirId)) throw Error('目录不存在');
    settings.dirId = dirId;
  });
  await refresh();
}
async function bindDirectory() {
  const projectId = state.projectId;
  const existing = await request('files.listAuthorizedDirs', { projectId });
  let picked;
  try {
    picked = await request('files.pickDirectory', { projectId, title: '选择要追踪的资源文件夹' });
  } catch (error) {
    if (!/timed out/i.test(error.message)) throw error;
    const fresh = (await request('files.listAuthorizedDirs', { projectId })).dirs.filter(
      (f) => !existing.dirs.some((d) => d.dirId === f.dirId)
    );
    if (fresh.length !== 1) throw Error('目录选择已超时，请重试');
    picked = fresh[0];
  }
  if (picked.cancelled || !picked.dirId || projectId !== state.projectId) return;
  const ctx = await repo.settingsChange(projectId, (settings) => {
    if (!settings.folders.some((f) => f.dirId === picked.dirId)) {
      const prefs = settings.folders.length ? {} : settings.initial;
      settings.folders.push(
        repo.profile({
          ...prefs,
          dirId: picked.dirId,
          displayName: picked.displayName,
          autoAiSummarize: false,
          aiConsent: false,
          legacy: false,
          archived: false
        })
      );
    }
    settings.dirId = picked.dirId;
  });
  await refresh();
  if (projectId !== state.projectId) return;
  await repo.startWatch(ctx);
  await runScan(false);
}
async function unbindDirectory() {
  const ctx = state.ctx;
  if (
    !(await confirmHost(
      '解除目录绑定',
      `将停止监听并撤销「${ctx.cfg.displayName}」的授权，保留版本历史。`,
      true
    ))
  )
    return;
  await repo.verify(ctx, true);
  const result = await request('files.revokeDirectory', { dirId: ctx.dirId });
  if (!result.removed) throw Error('撤销授权失败');
  await repo.stopWatch(ctx).catch(() => {});
  await repo.settingsChange(ctx.projectId, (settings) => {
    settings.folders.find((f) => f.dirId === ctx.dirId).archived = true;
    settings.dirId = settings.folders.find((f) => !f.archived)?.dirId || ctx.dirId;
  });
  await refresh();
  notice('已解除绑定，历史记录已保留');
}

async function updateSettings(patch) {
  const { projectId, dirId } = state.ctx;
  if (patch.ignore && (patch.ignore.length > 50 || patch.ignore.some((s) => s.length > 200))) {
    throw Error('最多 50 条规则，每条不超过 200 个字符');
  }
  if ('autoAiSummarize' in patch) patch.aiConsent = !!patch.autoAiSummarize;
  const ctx = await repo.settingsChange(projectId, (settings) => {
    if (dirId !== settings.dirId) throw Error('追踪目录已变更');
    Object.assign(dirId ? settings.folders.find((f) => f.dirId === dirId) : settings.initial, patch);
  });
  if (dirId && (patch.ignore || patch.ignoredPaths)) {
    if (patch.ignore) await repo.startWatch(ctx);
    await repo.edit(ctx, (data) => {
      data.pending = data.pending.filter((item) => !repo.ignored(ctx.cfg, item.path));
    });
    delete draft().ignore;
  }
  await refresh();
  if (dirId && patch.lfsSnapshotEnabled && state.ctx?.dirId === dirId && state.projectId === projectId) {
    await runScan(false);
    return;
  }
  notice('已保存设置', 'success');
}

async function createLedgerDatabase() {
  const ctx = state.ctx;
  const created = await request('databases.create', {
    projectId: ctx.projectId,
    name: '资源库台账',
    description: '项目资源库的版本记录',
    fields: ['说明', '提交时间', '变更文件数', 'AI摘要', '提交ID'].map((name) => ({
      name,
      type: name === '变更文件数' ? 'number' : 'text'
    }))
  });
  const id = created?.id || created?.database?.id || created?.databaseId;
  await repo.verify(ctx, true);
  if (!id) throw Error('多维表已创建，请重新选择');
  await loadDatabases(ctx.projectId);
  await updateSettings({ syncToDatabaseId: id });
}
function cancelScan() {
  if (scanning) scanning.cancelled = true;
}
async function runScan(full = false) {
  const job = { cancelled: false };
  scanning = job;
  const ctx = state.ctx;
  const check = () => {
    if (job.cancelled || ctx.projectId !== state.projectId || ctx.dirId !== state.ctx?.dirId)
      throw Error('已取消扫描');
  };
  progress('扫描目录…');
  render();
  try {
    const result = await repo.scan(ctx, {
      full,
      check,
      progress: (done, total) => {
        if (done % 10 === 0 || done === total) progress(`扫描 ${done} / ${total}`);
      }
    });
    await refresh();
    if (result.partial || result.failed) {
      notice(
        `扫描未完成。${result.partial ? '目录列表不完整。' : ''}${result.failed} 项读取失败，未核实的记录已保留。`,
        'warning'
      );
    } else notice((result.base ? '已建立基线' : '已完成扫描') + ` · ${result.total} 项`, 'success');
  } finally {
    if (scanning === job) scanning = null;
    render();
  }
}

function stage(paths, selected) {
  const ctx = state.ctx;
  const set = new Set(paths);
  for (const item of state.pending) if (set.has(item.path)) item.unstaged = !selected;
  stageWrites = stageWrites
    .then(() =>
      repo.edit(ctx, (data) => {
        for (const item of data.pending) if (set.has(item.path)) item.unstaged = !selected;
      })
    )
    .catch((error) => notice(error.message, 'error'));
  render();
}
async function manualCommit() {
  const ctx = state.ctx;
  const items = state.pending.filter((i) => !i.unstaged);
  const form = draft();
  const info = {
    message: form.message.trim() || '提交 ' + items.length + ' 项变更',
    tag: form.tag.trim() || undefined,
    link: form.linkId.trim() ? { type: form.linkType, id: form.linkId.trim() } : undefined
  };
  await stageWrites;
  await repo.verify(ctx, true);
  const result = await repo.commit(ctx, items, info);
  if (result.saved) Object.assign(form, { message: '', tag: '', linkId: '' });
  await refresh();
  const message = result.saved ? '已提交 ' + result.saved.changes.length + ' 项' : '没有可提交的变更';
  if (result.errors.length) notice(message + '。' + result.errors.slice(0, 3).join('；'), 'warning');
  else notice(message, result.saved ? 'success' : 'info');
}
async function restoreVersion(item, sha, path, copy) {
  const source = state.ctx;
  let ctx = source;
  if (source.cfg.archived) {
    if (!copy || !draft().copyTo) throw Error('请选择另存目标目录');
    ctx = repo.context(source.projectId, { folders: state.folders }, draft().copyTo);
  }
  const target = await repo.restore(ctx, item, sha, path, copy, source.dirId);
  if (target) {
    await refresh();
    notice((copy ? '已另存 ' : '已恢复 ') + target, 'success');
  }
}
async function pruneHistory(cutoff) {
  const result = await repo.prune(state.ctx, cutoff);
  if (!result) return;
  await refresh();
  notice(
    `已清理 ${result.removed} 条记录，` +
      (result.deleted === null ? '正在写入快照，暂缓回收' : `回收 ${result.deleted} 个对象`)
  );
}
async function loadDetail(id) {
  const ctx = state.ctx;
  const detail = await repo.detail(ctx, id);
  if (state.projectId === ctx.projectId && state.ctx.dirId === ctx.dirId) {
    state.detail = detail;
    state.visible = 60;
    render();
  }
  return detail;
}
async function findHistory({ query = '', type = '', from = '', to = '' }) {
  const ctx = state.ctx;
  const list = state.index.filter(repo.dateRange(from, to)),
    result = [];
  const q = query.trim().toLowerCase();
  for (const meta of list) {
    if (type && meta.counts && !meta.counts[type]) continue;
    const item = await repo.detail(ctx, meta.id);
    const matches = [item.message, item.tag, item.id, item.link?.id].some((v) =>
      v?.toLowerCase().includes(q)
    );
    if (
      q &&
      !matches &&
      !item.changes.some((e) => (!type || e.type === type) && e.path.toLowerCase().includes(q))
    )
      continue;
    if (type && !item.changes.some((e) => e.type === type)) continue;
    result.push(meta);
  }
  return result;
}
const weekMarkdown = (start, end) => repo.weekly(state.ctx, start, end);
async function generateWeekly() {
  const ctx = state.ctx;
  const { start, end } = draft();
  if (!start || !end) throw Error('请选择起止日期');
  const report = await weekMarkdown(start, end);
  if (report.commitCount) {
    const summary = await repo.approvedAi(ctx, report.markdown, true);
    if (summary) report.markdown += '\n\n## AI 汇报\n\n' + summary;
  }
  if (ctx.projectId === state.projectId && ctx.dirId === state.ctx?.dirId) state.report = report;
  render();
}

function formatSize(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MiB';
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GiB';
}

/* --------------------------------------------------------------- DOM 工具 */

function h(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = String(value);
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'checked' || key === 'disabled' || key === 'selected') {
        if (value) node.setAttribute(key, '');
      } else if (key === 'html') node.innerHTML = value;
      else node.setAttribute(key, String(value));
    }
  }
  for (const child of children.flat(4)) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)));
  }
  return node;
}

const el = {
  button(label, onClick, props) {
    return h('button', Object.assign({ type: 'button', class: 'ar-btn', onClick }, props || {}), label);
  },
  primary(label, onClick) {
    return h('button', { type: 'button', class: 'ar-btn ar-primary', onClick }, label);
  },
  danger(label, onClick) {
    return h('button', { type: 'button', class: 'ar-btn ar-danger', onClick }, label);
  },
  ghost(label, onClick, props) {
    return h('button', Object.assign({ type: 'button', class: 'ar-btn ar-ghost', onClick }, props || {}), label);
  },
  badge(text, kind) {
    return h('span', { class: 'ar-badge ' + (kind || '') }, text);
  }
};

const ICONS = {
  folder:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  file:
    '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  alert:
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'
};
function icon(name, cls) {
  return h('span', {
    class: 'ar-icon' + (cls ? ' ' + cls : ''),
    'aria-hidden': 'true',
    html:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" ' +
      'stroke-linecap="round" stroke-linejoin="round">' +
      ICONS[name] +
      '</svg>'
  });
}

const actions = (...nodes) => h('div', { class: 'ar-actions' }, ...nodes);
const muted = (text) => h('span', { class: 'ar-muted' }, text);
const field = (label, control) =>
  h('label', { class: 'ar-field' }, h('span', { class: 'ar-label' }, label), control);
const card = (title, body, tools) =>
  h(
    'section',
    { class: 'ar-card' },
    h('header', { class: 'ar-card-head' }, h('h3', null, title), tools || null),
    h('div', { class: 'ar-card-body' }, body)
  );
const button = (label, fn, props) => el.button(label, action(label + '…', fn), props);
const mini = (label, fn) => button(label, fn, { class: 'ar-btn ar-ghost ar-mini' });
const quiet = (label, fn) => el.ghost(label, fn, { class: 'ar-btn ar-ghost ar-mini' });
const primary = (label, fn) => el.primary(label, action(label + '…', fn));
const linkNames = { note: '笔记', experiment: '实验', run: '实验运行', paper: '文献' };
const formatTime = (iso) =>
  new Date(iso).toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

function select(items, current, fn, label, cls) {
  return h(
    'select',
    { class: cls, 'aria-label': label, onChange: (e) => fn(e.target.value) },
    items.map(([value, name]) => h('option', { value, selected: current === value }, name))
  );
}
function input(key, placeholder, options = {}) {
  const data = draft();
  return h('input', {
    placeholder,
    'aria-label': placeholder,
    value: data[key] || '',
    onInput: (e) => {
      data[key] = e.target.value;
    },
    ...options
  });
}

function badge(type) {
  return el.badge(labels[type], { add: 'ar-add', change: 'ar-chg', unlink: 'ar-del' }[type]);
}
function dirBar() {
  const cfg = state.cfg;
  const bound = !!cfg.dirId && !cfg.archived;
  const files = Object.values(state.head.files);
  const folders = state.folders.map((f) => [
    f.dirId,
    (f.archived ? '已归档 · ' : '') + f.displayName + ' · ' + f.dirId.slice(0, 6)
  ]);
  const status = bound
    ? `已记录 ${files.length} 个文件 · ${files.filter((f) => f.blob).length} 个快照`
    : cfg.archived
      ? '已解除授权，可查看版本记录。'
      : '';
  return h(
    'header',
    { class: 'ar-head' },
    h(
      'div',
      { class: 'ar-dir' },
      icon('folder'),
      h(
        'div',
        { class: 'ar-dir-text' },
        folders.length > 1
          ? select(
              folders,
              cfg.dirId,
              (id) => perform('切换目录…', () => selectDirectory(id)),
              '追踪目录',
              'ar-dir-select'
            )
          : h('div', { class: 'ar-dirname' }, cfg.displayName || '追踪目录'),
        status && muted(status)
      )
    ),
    h(
      'div',
      { class: 'ar-actions' },
      (state.busy || scanning) &&
        h('span', { class: 'ar-busy', role: 'status' }, state.busyLabel || '处理中…'),
      scanning && el.ghost('取消扫描', cancelScan, { id: 'ar-cancel' }),
      state.fileAccess && bound && button('快速扫描', () => runScan(false)),
      state.fileAccess && bound && button('全量校验', () => runScan(true)),
      state.fileAccess && button('添加目录…', bindDirectory)
    )
  );
}
function emptyState() {
  return h(
    'section',
    { class: 'ar-empty' },
    icon('folder'),
    h('h2', null, '还没有追踪目录'),
    h('p', null, '选择一个文件夹，资源库会记录其中的文件改动并保存版本，随时可以恢复或另存。'),
    state.fileAccess && primary('选择追踪文件夹…', bindDirectory)
  );
}
function banner(text, level, dismissible) {
  const name = level === 'success' ? 'check' : level === 'info' ? 'info' : 'alert';
  return h(
    'div',
    { class: 'ar-notice ar-' + level, role: 'status' },
    icon(name),
    h('span', { class: 'ar-notice-text' }, text),
    dismissible &&
      h(
        'button',
        {
          type: 'button',
          class: 'ar-icon-btn',
          'aria-label': '关闭提示',
          onClick: () => {
            state.notice = '';
            render();
          }
        },
        icon('close')
      )
  );
}
function storageCard() {
  const stats = state.blobStats;
  const entries = Object.values(state.head.files).filter((f) => f.blob);
  const hashes = new Set();
  let saved = 0;
  for (const f of entries) {
    if (hashes.has(f.sha256)) saved += f.size || 0;
    hashes.add(f.sha256);
  }
  return card(
    '快照存储',
    stats && muted(`全部目录共 ${stats.objectCount} 个对象 · ${formatSize(stats.totalBytes)}`),
    muted(`当前快照去重 ${entries.length - hashes.size} 项 · 节省 ${formatSize(saved)}`),
    h(
      'div',
      { class: 'ar-inline' },
      select(
        [
          ['30', '30 天以前'],
          ['90', '90 天以前'],
          ['180', '半年以前'],
          ['365', '一年以前'],
          ['pool', '仅回收孤立快照']
        ],
        draft().days,
        (v) => {
          draft().days = v;
        },
        '清理范围'
      ),
      el.danger(
        '检查并清理…',
        action('检查引用…', () =>
          pruneHistory(draft().days === 'pool' ? 0 : Date.now() - Number(draft().days) * 86400000)
        )
      )
    )
  );
}
function settingsCard() {
  const cfg = state.cfg,
    form = draft();
  const checkbox = (label, key) =>
    h(
      'label',
      { class: 'ar-check' },
      h('input', {
        type: 'checkbox',
        checked: cfg[key],
        onChange: (e) => {
          const checked = e.target.checked;
          perform('保存设置…', () => updateSettings({ [key]: checked }));
        }
      }),
      h('span', null, label)
    );
  return card('目录设置', [
    checkbox('文件变更后提示提交', 'autoPrompt'),
    checkbox('保存历史快照，支持恢复和另存', 'lfsSnapshotEnabled'),
    checkbox('使用 AI 摘要，每次发送前预览确认', 'autoAiSummarize'),
    h(
      'details',
      {
        class: 'ar-ignore',
        open: form.open ? '' : undefined,
        onToggle: (e) => {
          if (e.target.isConnected) form.open = e.target.open;
        }
      },
      h('summary', null, '忽略规则'),
      h(
        'div',
        { class: 'ar-ignore-body' },
        h(
          'textarea',
          {
            id: 'ar-ignore',
            rows: 5,
            spellcheck: 'false',
            'aria-label': '忽略规则，每行一条',
            onInput: (e) => {
              form.ignore = e.target.value;
            }
          },
          form.ignore ?? cfg.ignore.join('\n')
        ),
        button('保存规则', () =>
          updateSettings({
            ignore: (form.ignore ?? cfg.ignore.join('\n'))
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean)
          })
        ),
        cfg.ignoredPaths.length > 0 &&
          h(
            'div',
            { class: 'ar-ignored' },
            cfg.ignoredPaths.map((path) =>
              h(
                'div',
                { class: 'ar-ignored-row' },
                h('code', null, path),
                mini('取消忽略', () =>
                  updateSettings({ ignoredPaths: cfg.ignoredPaths.filter((p) => p !== path) })
                )
              )
            )
          )
      )
    ),
    cfg.dirId &&
      h(
        'div',
        { class: 'ar-db' },
        field(
          '提交台账',
          select(
            [['', '不同步'], ...state.databases.map((db) => [db.id, db.name || db.title || db.id])],
            cfg.syncToDatabaseId || '',
            (id) => perform('保存台账…', () => updateSettings({ syncToDatabaseId: id })),
            '多维表'
          )
        ),
        button('新建台账', createLedgerDatabase)
      ),
    h(
      'div',
      { class: 'ar-danger-zone' },
      muted('解除绑定后停止监听并撤销授权，版本历史保留。'),
      el.danger('解除绑定', action('解除绑定…', unbindDirectory))
    )
  ]);
}
function statusNote(name, title, detail) {
  return h(
    'div',
    { class: 'ar-uptodate' },
    icon(name),
    h('div', null, h('div', { class: 'ar-uptodate-title' }, title), detail && muted(detail))
  );
}
function upToDate() {
  const last = state.index[0];
  return statusNote(
    'check',
    '没有待提交的变更',
    last && '最近提交 · ' + (last.baseline ? '初始基线' : last.message) + ' · ' + formatTime(last.timestamp)
  );
}
function pendingCard() {
  const items = state.pending,
    form = draft();
  const chosen = items.filter((i) => !i.unstaged);
  const limit = state.page * 60;
  const counts = { add: 0, change: 0, unlink: 0 };
  const kinds = { add: 'ar-add', change: 'ar-chg', unlink: 'ar-del' };
  for (const item of items) counts[item.event] = (counts[item.event] || 0) + 1;
  const tools = h(
    'div',
    { class: 'ar-card-tools' },
    Object.keys(labels)
      .filter((key) => counts[key])
      .map((key) => el.badge(labels[key] + ' ' + counts[key], kinds[key])),
    items.length > 0 && h('span', { class: 'ar-grow' }),
    items.length > 0 && muted(`已选 ${chosen.length} / ${items.length}`),
    items.length > 0 &&
      quiet('全选', () =>
        stage(
          items.map((i) => i.path),
          true
        )
      ),
    items.length > 0 &&
      quiet('取消全选', () =>
        stage(
          items.map((i) => i.path),
          false
        )
      ),
    items.length > 0 &&
      mini('移除所选', async () => {
        const ctx = state.ctx;
        if (
          !chosen.length ||
          !(await confirmHost('从队列移除', '只移除已选择的待提交项，磁盘文件保持不变。重新扫描可找回。'))
        )
          return;
        const snapshot = new Map(chosen.map((i) => [i.path, repo.signature(i)]));
        await repo.verify(ctx, true);
        await repo.edit(ctx, (data) => {
          data.pending = data.pending.filter(
            (i) => !snapshot.has(i.path) || snapshot.get(i.path) !== repo.signature(i)
          );
        });
      })
  );
  return card(
    '待提交',
    [
      h(
        'div',
        { class: 'ar-pending-main' },
        items.length
          ? h(
              'ul',
              { class: 'ar-pending', 'data-scroll': 'pending' },
              items.slice(0, limit).map((item) =>
                h(
                  'li',
                  { dataset: { path: item.path } },
                  h('input', {
                    type: 'checkbox',
                    checked: !item.unstaged,
                    'aria-label': '暂存 ' + item.path,
                    onChange: (e) => stage([item.path], e.target.checked)
                  }),
                  badge(item.event),
                  h('code', { title: item.path }, item.path),
                  h('span', { class: 'ar-size' }, formatSize(item.size)),
                  mini('忽略', () =>
                    updateSettings({ ignoredPaths: [...state.cfg.ignoredPaths, item.path] })
                  )
                )
              )
            )
          : upToDate(),
        items.length > limit &&
          quiet('显示更多', () => {
            state.page++;
            render();
          })
      ),
      h(
        'div',
        { class: 'ar-commit-box' },
        field(
          '提交说明',
          h(
            'textarea',
            {
              id: 'ar-commit-message',
              rows: 3,
              maxlength: 10000,
              placeholder: '这次改了什么',
              onInput: (e) => {
                form.message = e.target.value;
              }
            },
            form.message
          )
        ),
        field('版本标签', input('tag', '里程碑或版本号', { id: 'ar-tag', maxlength: 80 })),
        field(
          '关联记录',
          h(
            'div',
            { class: 'ar-inline' },
            select(
              Object.entries(linkNames),
              form.linkType,
              (v) => {
                form.linkType = v;
              },
              '关联类别'
            ),
            input('linkId', '记录 ID', { id: 'ar-link-id', maxlength: 128 })
          )
        ),
        button(chosen.length ? `提交 ${chosen.length} 项` : '提交所选', manualCommit, {
          class: 'ar-btn ar-primary',
          disabled: !chosen.length
        })
      )
    ],
    tools
  );
}

function fileActions(path) {
  if (!state.fileAccess || state.cfg.archived) return [];
  const params = repo.fileParams(state.ctx, path);
  return ['定位', '打开'].map((title, i) =>
    mini(title, async () => {
      const result = await request(i ? 'files.open' : 'files.revealInFolder', params);
      if (result?.ok === false) throw Error(title + '失败');
    })
  );
}
function recovery(item, entry) {
  if (!state.fileAccess) return [];
  if (state.cfg.archived && !draft().copyTo) return [];
  const verified =
    !state.cfg.archived && item.dirId === state.ctx.dirId && item.projectId === state.projectId;
  const actions = [];
  const version = (sha, label, trusted = true) => {
    if (verified && trusted)
      actions.push(mini('恢复' + label, () => restoreVersion(item, sha, entry.path, false)));
    actions.push(mini('另存' + label, () => restoreVersion(item, sha, entry.path, true)));
  };
  if (entry.blob && entry.newSha256) version(entry.newSha256, '此版');
  if ((entry.oldBlob || (!item.dirId && entry.blob)) && entry.oldSha256)
    version(
      entry.oldSha256,
      '变更前',
      entry.oldDirId === state.ctx.dirId && entry.oldProjectId === state.projectId
    );
  return actions;
}
function renderDetail(item) {
  const show = item.changes.slice(0, state.visible);
  const link = item.link;
  const targets = state.folders
    .filter((f) => !f.archived)
    .map((f) => [f.dirId, f.displayName + ' · ' + f.dirId.slice(0, 6)]);
  return card(
    item.baseline ? '初始基线' : item.message,
    [
      state.fileAccess &&
        state.cfg.archived &&
        targets.length > 0 &&
        field(
          '另存到',
          select(
            [['', '选择另存目标目录'], ...targets],
            draft().copyTo || '',
            (v) => {
              draft().copyTo = v;
              render();
            },
            '另存目标目录'
          )
        ),
      h(
        'div',
        { class: 'ar-meta-row' },
        muted(formatTime(item.timestamp)),
        muted(item.changes.length + ' 项'),
        item.tag && el.badge(item.tag, 'ar-ai'),
        h('span', { class: 'ar-grow' }),
        link &&
          button(`打开${linkNames[link.type]} · ${link.id}`, () =>
            request('ui.navigate', {
              projectId: state.projectId,
              target: 'entity',
              entityType: link.type,
              entityId: link.id
            })
          )
      ),
      item.aiSummary && h('blockquote', { class: 'ar-aisummary' }, item.aiSummary),
      h(
        'div',
        { class: 'ar-files' },
        show.map((entry) => {
          const diff = repo.difference(entry.before, entry.textSummary);
          return h(
            'div',
            { class: 'ar-file' },
            h(
              'div',
              { class: 'ar-file-row' },
              badge(entry.type),
              h('code', { title: entry.path }, entry.path),
              h('span', { class: 'ar-size' }, formatSize(entry.size)),
              h(
                'span',
                {
                  class: 'ar-sha',
                  title: entry.newSha256 || entry.oldSha256
                },
                clip(entry.newSha256 || entry.oldSha256, 12)
              ),
              entry.type !== 'unlink' && fileActions(entry.path),
              recovery(item, entry)
            ),
            diff &&
              h(
                'details',
                { class: 'ar-preview' },
                h('summary', null, '文本差异（节选）'),
                h(
                  'pre',
                  null,
                  diff
                    .split('\n')
                    .map((line) =>
                      h('span', { class: line[0] === '+' ? 'ar-plus' : 'ar-minus' }, line + '\n')
                    )
                )
              )
          );
        })
      ),
      show.length < item.changes.length &&
        quiet('显示更多文件', () => {
          state.visible += 60;
          render();
        })
    ]
  );
}
function timelineView() {
  const form = draft();
  const items = state.results || state.index;
  const limit = state.page * 60;
  return h(
    'div',
    { class: 'ar-timeline' + (state.detail ? ' has-detail' : '') },
    h(
      'div',
      { class: 'ar-toolbar' },
      h(
        'div',
        { class: 'ar-search' },
        icon('search'),
        input('query', '文件名、说明、标签或 ID', { id: 'ar-history-query' })
      ),
      select(
        [['', '所有变更'], ...Object.entries(labels)],
        form.type,
        (v) => {
          form.type = v;
        },
        '变更类型'
      ),
      field('开始', input('from', '开始日期', { type: 'date', id: 'ar-history-from' })),
      field('结束', input('to', '结束日期', { type: 'date', id: 'ar-history-to' })),
      h(
        'div',
        { class: 'ar-actions' },
        primary('筛选', async () => {
          const ctx = state.ctx;
          const results = await findHistory(form);
          if (ctx.projectId === state.projectId && ctx.dirId === state.ctx?.dirId) {
            state.results = results;
            state.detail = null;
            state.page = 1;
          }
        }),
        el.ghost('重置', () => {
          Object.assign(form, { query: '', type: '', from: '', to: '' });
          state.results = null;
          state.page = 1;
          render();
        })
      )
    ),
    card('提交时间线', [
      !items.length && muted('没有匹配的版本'),
      h(
        'ul',
        { class: 'ar-commits', 'data-scroll': 'commits' },
        items
          .slice(0, limit)
          .map((meta) =>
            h(
              'li',
              null,
              h(
                'button',
                {
                  type: 'button',
                  class: 'ar-commit' + (state.detail?.id === meta.id ? ' ar-active' : ''),
                  onClick: action('加载版本…', () => loadDetail(meta.id))
                },
                h('span', { class: 'ar-date' }, formatTime(meta.timestamp)),
                h(
                  'span',
                  { class: 'ar-msg', title: meta.message },
                  meta.baseline ? '初始基线' : meta.message
                ),
                muted(`${meta.fileCount ?? '—'} 项`),
                meta.tag ? el.badge(meta.tag, 'ar-ai') : meta.hasAiSummary && el.badge('AI', 'ar-ai')
              )
            )
          )
      ),
      items.length > limit &&
        quiet('更多版本', () => {
          state.page++;
          render();
        })
    ]),
    state.detail && renderDetail(state.detail)
  );
}

const byName = (a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
function buildTree(entries) {
  const root = { name: '', path: '', dirs: new Map(), files: [], count: 0 };
  for (const [path, meta] of entries) {
    const parts = path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      let next = node.dirs.get(parts[i]);
      if (!next) {
        next = {
          name: parts[i],
          path: parts.slice(0, i + 1).join('/'),
          dirs: new Map(),
          files: [],
          count: 0
        };
        node.dirs.set(parts[i], next);
      }
      next.count++;
      node = next;
    }
    node.files.push({ name: parts[parts.length - 1], path, meta });
  }
  return root;
}
function treeView() {
  const entries = Object.entries(state.head.files);
  const query = state.treeFilter.trim().toLowerCase();
  const shown = entries.filter(([path]) => path.toLowerCase().includes(query));
  const limit = state.page * 200;
  let budget = limit;
  let more = false;
  const fileRow = (name, path, meta) =>
    h(
      'div',
      { class: 'ar-tree-row ar-tree-file' },
      icon('file'),
      h('span', { class: 'ar-tree-name', title: path }, name),
      meta.blob && el.badge('快照', 'ar-ok'),
      h('span', { class: 'ar-size' }, formatSize(meta.size)),
      h('span', { class: 'ar-sha', title: meta.sha256 }, clip(meta.sha256, 12)),
      h(
        'span',
        { class: 'ar-row-actions' },
        fileActions(path),
        meta.blob &&
          recovery(
            { dirId: meta.dirId, projectId: meta.projectId },
            { path, newSha256: meta.sha256, blob: true }
          )
      )
    );
  const branch = (node) => {
    const rows = [];
    for (const dir of [...node.dirs.values()].sort(byName)) {
      if (budget <= 0) {
        more = true;
        break;
      }
      budget--;
      const open = state.treeOpen.has(dir.path);
      rows.push(
        h(
          'div',
          { class: 'ar-tree-row' },
          h(
            'button',
            {
              type: 'button',
              class: 'ar-tree-folder',
              'aria-expanded': String(open),
              onClick: () => {
                if (open) state.treeOpen.delete(dir.path);
                else state.treeOpen.add(dir.path);
                render();
              }
            },
            icon('chevron', 'ar-chevron'),
            icon('folder'),
            h('span', { class: 'ar-tree-name' }, dir.name),
            h('span', { class: 'ar-tree-count' }, dir.count + ' 个文件')
          )
        )
      );
      if (open) rows.push(h('div', { class: 'ar-tree-children' }, branch(dir)));
    }
    for (const file of node.files.slice().sort(byName)) {
      if (budget <= 0) {
        more = true;
        break;
      }
      budget--;
      rows.push(fileRow(file.name, file.path, file.meta));
    }
    return rows;
  };
  let rows;
  if (query) {
    rows = shown.slice(0, limit).map(([path, meta]) => fileRow(path, path, meta));
    more = shown.length > limit;
  } else {
    const root = buildTree(shown);
    if (!state.treeReady) {
      state.treeReady = true;
      for (const dir of root.dirs.values()) state.treeOpen.add(dir.path);
    }
    rows = branch(root);
  }
  return card(
    '文件树',
    [
      h('div', { class: 'ar-tree', 'data-scroll': 'tree' }, rows),
      more &&
        quiet('更多文件', () => {
          state.page++;
          render();
        })
    ],
    h(
      'div',
      { class: 'ar-card-tools' },
      muted(`${shown.length} / ${entries.length}`),
      h(
        'div',
        { class: 'ar-search ar-search-sm' },
        icon('search'),
        h('input', {
          id: 'ar-tree-filter',
          placeholder: '按文件路径查找',
          'aria-label': '按文件路径查找',
          value: state.treeFilter,
          onInput: (e) => {
            state.treeFilter = e.target.value;
            state.page = 1;
            render();
          }
        })
      )
    )
  );
}
function weeklyView() {
  const report = state.report;
  return h(
    'div',
    { class: 'ar-weekly' + (report ? ' has-report' : '') },
    h(
      'div',
      { class: 'ar-toolbar ar-dates' },
      field('开始', input('start', '开始日期', { type: 'date', id: 'ar-weekly-start' })),
      field('结束', input('end', '结束日期', { type: 'date', id: 'ar-weekly-end' })),
      primary('生成汇总', generateWeekly)
    ),
    report &&
      card('变更统计', [
        muted(`共 ${report.commitCount} 次提交`),
        h(
          'div',
          { class: 'ar-chart' },
          Object.entries(report.totals).map(([key, n]) =>
            h(
              'div',
              { class: 'ar-chart-row' },
              badge(key),
              h(
                'div',
                { class: 'ar-bar' },
                h('span', {
                  class: 'ar-bar-' + key,
                  style:
                    'width:' +
                    Math.round((n / Math.max(1, ...Object.values(report.totals))) * 100) +
                    '%'
                })
              ),
              h('span', { class: 'ar-num' }, String(n))
            )
          )
        ),
        actions(
          button('写入项目笔记', async () => {
            await repo.writeNote(state.ctx, report);
            notice('已写入项目笔记', 'success');
          }),
          button('复制 Markdown', async () => {
            await request('clipboard.write', { text: report.markdown });
            notice('已复制 Markdown', 'success');
          }),
          button('打开周报', () =>
            request('ui.navigate', { target: 'weekly', projectId: state.projectId })
          )
        )
      ]),
    report &&
      card('Markdown 预览', h('pre', { class: 'ar-md', 'data-scroll': 'report' }, report.markdown))
  );
}
function render() {
  const root = document.getElementById('plugin-root');
  if (!root) return;
  const focused = document.activeElement;
  const cursor = focused?.id ? [focused.id, focused.selectionStart, focused.selectionEnd] : null;
  const scroll = root.scrollTop;
  const scope = state.ctx?.key || '';
  for (const node of root.querySelectorAll('[data-scroll]'))
    scrolls.set(scope + '|' + node.dataset.scroll, node.scrollTop);
  if (!state.cfg) {
    root.replaceChildren(
      h('div', { class: 'ar-boot' }, state.notice || (state.projectId ? '加载资源库…' : '请先打开项目'))
    );
    return;
  }
  const empty = !state.folders.length;
  const tabs = [
    ['overview', '概览'],
    ['timeline', '时间线'],
    ['tree', '文件树'],
    ['weekly', '汇总'],
    ...(state.fileAccess ? [['settings', '设置']] : [])
  ];
  const views = {
    overview: () =>
      h(
        'div',
        { class: 'ar-overview' },
        state.fileAccess && state.cfg.dirId && !state.cfg.archived
          ? pendingCard()
          : card('待提交', statusNote('info', '已停止追踪', '解除绑定后不再记录新的改动，历史版本仍可查看。'))
      ),
    timeline: timelineView,
    tree: treeView,
    weekly: weeklyView,
    settings: () =>
      state.cfg.archived
        ? muted('已归档的目录不再追踪变更')
        : h('div', { class: 'ar-settings' }, settingsCard(), state.cfg.dirId && storageCard())
  };
  const notices = [
    (!state.fileAccess || !state.fileWatch) &&
      banner(
        state.fileAccess ? '当前版本不支持自动监听，请手动扫描。' : '当前版本不支持自动监听和扫描，可查看已有记录。',
        'warning'
      ),
    state.notice && banner(state.notice, state.level, true)
  ].filter(Boolean);
  const banners = notices.length ? h('div', { class: 'ar-banners' }, notices) : null;
  const panel = h(
    'div',
    { class: 'ar-panel' },
    empty
      ? [banners, emptyState()]
      : [
          dirBar(),
          h(
            'nav',
            { class: 'ar-tabs' },
            tabs.map(([id, title]) =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'ar-tab' + (state.tab === id ? ' ar-active' : ''),
                  onClick: () => {
                    state.tab = id;
                    state.page = 1;
                    render();
                  }
                },
                title,
                id === 'overview' &&
                  state.pending.length > 0 &&
                  h('span', { class: 'ar-count' }, String(state.pending.length))
              )
            )
          ),
          banners,
          h('main', { class: 'ar-main' }, views[state.tab]())
        ]
  );
  if (state.busy)
    for (const element of panel.querySelectorAll('input,button,textarea,select')) {
      if (element.id !== 'ar-cancel') element.disabled = true;
    }
  root.replaceChildren(panel);
  for (const node of root.querySelectorAll('[data-scroll]')) {
    const saved = scrolls.get(scope + '|' + node.dataset.scroll);
    if (saved) node.scrollTop = saved;
  }
  if (cursor && !state.busy) {
    const input = document.getElementById(cursor[0]);
    if (input) {
      input.focus({ preventScroll: true });
      if (cursor[1] !== null) input.setSelectionRange(cursor[1], cursor[2]);
    }
  }
  root.scrollTop = scroll;
  if (!window.ResizeObserver) autoResize(root);
}
let lastHeight = 0;
function autoResize(root) {
  requestAnimationFrame(() => {
    // Document height includes the previous iframe height, even when content shrinks.
    const height = Math.max(320, Math.ceil(root.getBoundingClientRect().height));
    if (height !== lastHeight) {
      lastHeight = height;
      try {
        bridge.resize(window.innerWidth || 480, Math.min(9800, height + 8));
      } catch {}
    }
  });
}
function passiveRefresh() {
  if (document.hidden || state.busy || document.activeElement?.matches('input,textarea,select')) return;
  refresh(true);
}

bridge.onEvent((event) => {
  if (event.type === 'host.context' || event.type === 'project.changed') {
    const id = event.payload?.projectId;
    if (id !== undefined) switchProject(id);
  }
  if (event.type === 'files.changed' && event.payload?.projectId === state.projectId) {
    clearTimeout(eventTimer);
    eventTimer = setTimeout(passiveRefresh, 1200);
  }
});
(async function bootstrap() {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  // The host serves this frame from __host__/ inside the plugin directory.
  link.href = '../assets/styles.css';
  document.head.appendChild(link);
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const host = await request('host.getContext');
      state.fileAccess = host.fileAccessSupported !== false;
      state.fileWatch = host.fileWatchSupported !== false;
      if (!state.projectId) await switchProject(host.activeProjectId);
      break;
    } catch (error) {
      if (!/not connected/i.test(error.message)) {
        notice('无法加载插件：' + error.message, 'error');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  render();
  const root = document.getElementById('plugin-root');
  if (root && window.ResizeObserver) new ResizeObserver(() => autoResize(root)).observe(root);
  document.addEventListener('visibilitychange', passiveRefresh);
  setInterval(passiveRefresh, 15000);
})();
