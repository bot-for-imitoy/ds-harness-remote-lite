/**
 * Copy for the Remote Lite page. The large plugin locale table stays dedicated
 * to the existing Remote surfaces; this page is self-contained and only needs
 * Chinese and English with an English fallback for the other supported locales.
 */

export type LiteStrings = ReturnType<typeof liteText>

export function liteText(lang: string): {
  title: string
  subtitle: string
  tabsWorkspaces: string
  tabsSessions: string
  tabsModels: string
  search: string
  allSessions: string
  open: string
  openFull: string
  openWorkspace: string
  openSession: string
  viewSessions: string
  cachePaused: string
  pauseCache: string
  resumeCache: string
  cacheNow: string
  clearCache: string
  clearCacheConfirm: string
  cacheCleared: string
  cacheSummary: string
  cacheIdle: string
  cacheQueue: string
  cacheRunning: string
  cacheLastSync: string
  cacheNever: string
  online: string
  offline: string
  localHost: string
  remoteHost: string
  noWorkspaces: string
  noSessions: string
  noModels: string
  loading: string
  cached: string
  live: string
  notCached: string
  model: string
  defaultModel: string
  selectSessionForModel: string
  selectModel: string
  modelUpdated: string
  modelFailed: string
  reasoning: string
  reasoningDefault: string
  workspace: string
  sessionCount: string
  updated: string
  running: string
  idle: string
  blank: string
  details: string
  detailsHint: string
  detailsLoading: string
  detailsCached: string
  lastTurn: string
  cwd: string
  parent: string
  path: string
  sessionsHint: string
  workspacesHint: string
  modelsHint: string
  filesCached: string
  filesHint: string
  cacheFiles: string
  fileQueued: string
  fileCached: string
  fileCacheFailed: string
  openCached: string
  saveCached: string
  openAndCache: string
  saveAndCache: string
  cacheNowToast: string
  cachePausedToast: string
  cacheResumedToast: string
  allCached: string
  refresh: string
  localOnlyNotice: string
  archive: string
  archived: string
  pinned: string
  copyPath: string
  copied: string
  searchModels: string
  providerFailures: string
  noMatch: string
  retry: string
  close: string
  closeLabel: string
  openLite: string
  backToChat: string
} {
  if (lang === 'zh') {
    return {
      title: '远程轻量界面',
      subtitle: '只显示工作区、会话与模型；数据优先来自本机缓存',
      tabsWorkspaces: '工作区',
      tabsSessions: '会话',
      tabsModels: '模型',
      search: '搜索工作区、会话或模型',
      allSessions: '全部会话',
      open: '打开',
      openFull: '打开完整对话',
      openWorkspace: '打开工作区',
      openSession: '打开会话',
      viewSessions: '查看会话',
      cachePaused: '缓存已暂停',
      pauseCache: '暂停后台缓存',
      resumeCache: '继续后台缓存',
      cacheNow: '立即缓存',
      clearCache: '清除缓存',
      clearCacheConfirm: '清除本机的远程轻量缓存？会话仍保留在远端。',
      cacheCleared: '本机缓存已清除。',
      cacheSummary: '缓存 {sessions} 个会话 · {details} 个详情 · {models} 个模型',
      cacheIdle: '后台缓存空闲',
      cacheQueue: '队列 {count}',
      cacheRunning: '正在缓存：{label}',
      cacheLastSync: '上次同步 {time}',
      cacheNever: '尚未同步',
      online: '已连接',
      offline: '离线',
      localHost: '本机',
      remoteHost: '远程主机',
      noWorkspaces: '还没有工作区。连接远程主机后会自动缓存。',
      noSessions: '没有匹配的会话。',
      noModels: '尚未读取到模型目录。',
      loading: '读取中…',
      cached: '本地缓存',
      live: '实时',
      notCached: '未缓存',
      model: '模型',
      defaultModel: '默认模型',
      selectSessionForModel: '先选择一个会话，才能切换它的模型。',
      selectModel: '选择模型',
      modelUpdated: '模型已切换。',
      modelFailed: '模型切换失败。',
      reasoning: '推理强度',
      reasoningDefault: '默认',
      workspace: '工作区',
      sessionCount: '共 {count} 个会话',
      updated: '更新于 {time}',
      running: '运行中',
      idle: '空闲',
      blank: '空白会话',
      details: '会话详情',
      detailsHint: '点击左侧或中间的会话查看缓存详情。',
      detailsLoading: '正在从远端读取会话详情…',
      detailsCached: '详情已缓存',
      lastTurn: '最近轮次',
      cwd: '目录',
      parent: '父会话',
      path: '路径',
      sessionsHint: '会话元数据会立即从本机缓存显示，同时在空闲时后台补齐。',
      workspacesHint: '工作区来自本机快照与缓存；点击即可查看其中的会话。',
      modelsHint: '模型目录会缓存在本机，切换只影响当前会话。',
      filesCached: '已缓存 {count} 个文件（{size}）',
      filesHint: '交付产物与消息附件在空闲时会预取到本机，右键菜单可直接打开本地副本。',
      cacheFiles: '缓存本会话文件',
      fileQueued: '已加入本地缓存队列。',
      fileCached: '文件已缓存到本机。',
      fileCacheFailed: '文件缓存失败。',
      openCached: '打开本地副本',
      saveCached: '保存本地副本',
      openAndCache: '打开并缓存到本机',
      saveAndCache: '缓存并保存到本机',
      cacheNowToast: '已开始优先缓存。',
      cachePausedToast: '后台缓存已暂停。',
      cacheResumedToast: '后台缓存已继续。',
      allCached: '没有需要补缓存的会话。',
      refresh: '刷新',
      localOnlyNotice: '当前是本机工作区；连接远程主机后会自动启用后台缓存。',
      archive: '归档',
      archived: '已归档',
      pinned: '置顶',
      copyPath: '复制路径',
      copied: '已复制。',
      searchModels: '搜索模型',
      providerFailures: '部分提供方读取失败',
      noMatch: '没有匹配结果。',
      retry: '重试',
      close: '关闭',
      closeLabel: '关闭轻量界面',
      openLite: '轻量界面',
      backToChat: '返回对话',
    }
  }
  return {
    title: 'Remote Lite',
    subtitle: 'Workspaces, sessions and models only — cached locally first',
    tabsWorkspaces: 'Workspaces',
    tabsSessions: 'Sessions',
    tabsModels: 'Models',
    search: 'Search workspaces, sessions or models',
    allSessions: 'All sessions',
    open: 'Open',
    openFull: 'Open full conversation',
    openWorkspace: 'Open workspace',
    openSession: 'Open session',
    viewSessions: 'View sessions',
    cachePaused: 'Caching paused',
    pauseCache: 'Pause background cache',
    resumeCache: 'Resume background cache',
    cacheNow: 'Cache now',
    clearCache: 'Clear cache',
    clearCacheConfirm: 'Clear the local Remote Lite cache? Remote sessions are untouched.',
    cacheCleared: 'Local cache cleared.',
    cacheSummary: '{sessions} sessions · {details} details · {models} models cached',
    cacheIdle: 'Background cache idle',
    cacheQueue: '{count} queued',
    cacheRunning: 'Caching: {label}',
    cacheLastSync: 'Last sync {time}',
    cacheNever: 'Not synced yet',
    online: 'Connected',
    offline: 'Offline',
    localHost: 'This device',
    remoteHost: 'Remote Host',
    noWorkspaces: 'No workspaces yet. Connect a Remote Host to start caching.',
    noSessions: 'No matching sessions.',
    noModels: 'The model catalog has not been read yet.',
    loading: 'Loading…',
    cached: 'Local cache',
    live: 'Live',
    notCached: 'Not cached',
    model: 'Model',
    defaultModel: 'Default model',
    selectSessionForModel: 'Select a session before switching its model.',
    selectModel: 'Select model',
    modelUpdated: 'Model switched.',
    modelFailed: 'Could not switch the model.',
    reasoning: 'Reasoning',
    reasoningDefault: 'Default',
    workspace: 'Workspace',
    sessionCount: '{count} sessions',
    updated: 'Updated {time}',
    running: 'Running',
    idle: 'Idle',
    blank: 'Blank session',
    details: 'Session detail',
    detailsHint: 'Pick a session to see its cached detail.',
    detailsLoading: 'Reading session detail from the Host…',
    detailsCached: 'Detail cached',
    lastTurn: 'Last turn',
    cwd: 'Directory',
    parent: 'Parent',
    path: 'Path',
    sessionsHint: 'Session metadata paints from the local cache, then fills in while idle.',
    workspacesHint: 'Workspaces come from live snapshots and the local cache.',
    modelsHint: 'The model catalog is cached locally; switching affects the selected session only.',
    filesCached: '{count} files cached ({size})',
    filesHint: 'Deliverables and attachments are prefetched while idle; the context menu opens the local copy.',
    cacheFiles: 'Cache this session’s files',
    fileQueued: 'Added to the local cache queue.',
    fileCached: 'File cached locally.',
    fileCacheFailed: 'File caching failed.',
    openCached: 'Open local copy',
    saveCached: 'Save local copy',
    openAndCache: 'Open and cache locally',
    saveAndCache: 'Cache and save locally',
    cacheNowToast: 'Priority caching started.',
    cachePausedToast: 'Background caching paused.',
    cacheResumedToast: 'Background caching resumed.',
    allCached: 'No sessions need caching.',
    refresh: 'Refresh',
    localOnlyNotice: 'This is the local workspace. Background caching turns on after you connect a Remote Host.',
    archive: 'Archive',
    archived: 'Archived',
    pinned: 'Pinned',
    copyPath: 'Copy path',
    copied: 'Copied.',
    searchModels: 'Search models',
    providerFailures: 'Some providers failed',
    noMatch: 'No matches.',
    retry: 'Retry',
    close: 'Close',
    closeLabel: 'Close Remote Lite',
    openLite: 'Lite UI',
    backToChat: 'Back to conversation',
  }
}
