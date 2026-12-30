/**
 * Client half of dsh-machine-context: the "机器上下文" global panel.
 *
 * 左侧全局面板入口 + 主区域页面 + DSH 设置页分区（面板被取消固定后仍可进入设置与打开面板）：
 *   - 机器列表（显示名 + 主机名，本机徽标）
 *   - 添加/编辑机器：内置结构化属性表单 + 自定义文字字段（key/text）
 *   - 所有读写都走 Host 的 HTTP 路由 /dsh-machine-context/api/*，浏览器不碰文件系统
 */
window.__ModuleLoader__.load({
  id: 'dsh-machine-context',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    let createPortal = null
    try {
      const reactDOM = require('react-dom')
      if (typeof reactDOM?.createPortal === 'function') createPortal = reactDOM.createPortal.bind(reactDOM)
    } catch { /* 宿主未提供 react-dom 时退回原位渲染 */ }
    const NS = 'machineContext'
    const PANEL_ID = 'machine-context'
    const API_BASE = '/dsh-machine-context/api'

    // ───────────────────────────── locale ─────────────────────────────

    const zh = {
      panel: '机器上下文',
      title: '机器上下文',
      subtitle: '管理整个环境中各台机器的硬件、存储与使用规则',
      machines: '机器',
      dragSort: '拖动调整顺序',
      refresh: '刷新',
      add: '新建',
      initLocal: '以本机信息初始化记录',
      updateLocal: '以本机信息更新记录',
      initRemote: '以远程信息初始化记录',
      updateRemote: '以远程信息更新记录',
      initRemoteBusy: '正在连接远程机器并采集…',
      updateRemoteBusy: '正在连接远程机器并采集…',
      remoteInitTitle: '以远程信息初始化记录',
      remoteUpdateTitle: '以远程信息更新记录',
      remoteMethod: '登录形式',
      remoteMethodSsh: 'SSH',
      remoteHost: '主机地址',
      remoteHostPh: '例如 192.168.1.22 或主机名',
      remotePort: '端口',
      remoteUser: '用户名',
      remoteAuthType: '认证方式',
      remoteAuthPassword: '密码',
      remoteAuthKeyFile: '本机 ~/.ssh 私钥',
      remoteAuthPrivateKey: '手动输入私钥',
      remoteAuthAgent: 'SSH Agent / 别名',
      remotePassword: 'SSH 密码',
      remotePrivateKey: 'SSH 私钥内容（PEM / OpenSSH 格式）',
      remoteKeySelect: '选择本机私钥',
      remoteNoLocalKeys: '~/.ssh 下没有找到可用的私钥，可在下方填写自定义路径或选择文件，或改用密码 / SSH Agent。',
      remoteKeyCustom: '自定义私钥路径（可选，填了优先于上面所选）',
      remoteKeyChooseFile: '选择文件…',
      remoteKeyEncryptedHint: '该私钥带口令；远程采集无法输入口令（非交互），请改用 SSH Agent / 别名，或换用无口令私钥。',
      remoteKeyEncryptedSuffix: '（带口令）',
      remoteKeyHint: '这里填本机持有的 SSH 私钥，对应的公钥需要已经放进远程机器的 ~/.ssh/authorized_keys；也可以用本机 ssh-agent 或 ~/.ssh/config 别名。',
      remoteAlias: 'SSH 别名（~/.ssh/config）',
      remoteAliasHint: '填写别名时优先使用别名；不填别名则用上方主机/端口/用户名配合本机 ssh-agent。',
      remoteCredentialHint: '凭据只在本次远程采集时保存在插件内存里，不进入 AI 对话记录；密码在采集完成后会询问是否保存到 DSH 凭据服务，本机私钥文件只记录路径、不保存私钥内容。',
      remoteWindowsHint: '目标为 Windows 时需先启用 OpenSSH Server（可选功能）并放行 SSH 端口。',
      remoteStart: '开始采集',
      remoteStarting: '正在连接并采集…',
      remoteFormInvalid: '请填写必需的主机和凭据信息',
      remoteUpdateNeedsSaved: '远程更新需要当前记录已保存；请先保存记录',
      remoteUpdateReuseError: '复用已有 SSH 登录方式失败，请填写远程连接信息',
      initLocalBusy: '正在启动以本机信息初始化的会话…',
      updateLocalBusy: '正在启动以本机信息更新的会话…',
      sessionStarted: '已在新会话中启动「{title}」（默认工作区），请在该会话里与 AI 确认并保存',
      sessionStartFailed: '启动会话失败',
      updateNeedsLocal: '当前主机尚未登记为机器记录，无法按本机信息更新；请先以本机信息初始化记录或新建机器',
      exportButton: '导出',
      importButton: '导入',
      exportDone: '已导出机器上下文文件',
      exportFailed: '导出失败',
      importFailed: '导入失败',
      importInvalidFile: '文件不是有效的 JSON',
      importPreviewTitle: '导入机器上下文',
      importSource: '导出来源：{from}',
      importExportedAt: '导出时间：{time}',
      importMachines: '机器记录（{count} 条）',
      importMode: '导入方式',
      importModeOverwrite: '覆盖导入（整份替换）',
      importModeOverwriteHint: '用文件里的机器记录整份替换当前机器上下文；当前数据会自动备份。',
      importModeMerge: '增量导入（按主机名合并）',
      importModeMergeHint: '按机器真实主机名匹配：已有同主机名记录更新，新机器追加，其它本机记录保留。',
      importKeepRefs: '保留导入的凭据引用名、SSH 别名与私钥路径',
      importKeepRefsHint: '默认保留（推荐）：引用名、别名与私钥路径随记录一起导入，方便各机器复用同名引用和同一私钥路径；本机未配置的引用或无效路径会在面板标红并可一键设置。取消勾选则导入时清空这三项。',
      importLocalFound: '将在导入文件中找到本机记录：{name}（{hostname}）',
      importLocalMissing: '导入文件里没有本机 {hostname} 的记录；导入时会保留本机当前记录。',
      importLocalMissingNoExisting: '导入文件里没有本机 {hostname} 的记录，且本机当前也没有登记记录。',
      importExistingWarning: '当前已有 {count} 条机器记录；覆盖导入会替换它们。',
      importMergeSummary: '增量导入将匹配 {matched} 条已有记录，新增 {added} 条。',
      importNameConflicts: '发现名称冲突：{list}',
      importSettings: '同时导入插件设置：自定义字段 {fields} 个、策略覆盖 {locales} 个、AI 配置：{ai}',
      importSettingsNone: '文件不含插件设置，本地设置保持不变',
      importSettingsAiNone: '跟随 DSH 默认',
      importCredentials: '凭据引用检查（{count} 个）',
      importNoCredentials: '文件里没有凭据引用',
      importCredConfigured: '本机已配置',
      importCredMissing: '本机未配置',
      importKeyPaths: '私钥路径检查（{count} 个）',
      importNoKeyPaths: '文件里没有私钥路径',
      importKeyPathValid: '本机可用',
      importKeyPathInvalid: '本机不可用',
      importKeyPathUnknown: '未检查',
      importConfirm: '确认导入',
      importImporting: '正在导入…',
      importSuccess: '已导入，当前共 {count} 条机器记录',
      importPreservedLocal: '；文件没有本机记录，已保留本机原记录',
      importBackup: '原数据已备份到 {path}',
      missingCredTitle: '登录凭据待处理',
      missingCredHint: '机器「{name}」引用了以下在本机 DSH 凭据服务中不存在的凭据引用。设置后对应功能才能使用：',
      missingCredUnavailable: '当前 profile 没有可用的凭据服务，无法在这里设置凭据。',
      missingCredSave: '保存凭据',
      missingCredLater: '稍后处理',
      missingCredFab: '⚠ {count} 个凭据引用未配置',
      missingKeyPathFab: '⚠ {count} 个私钥路径无效',
      missingCredFabAll: '⚠ {count} 项登录凭据待处理',
      missingKeyHint: '机器「{name}」引用的这些私钥路径在本机不可用，请点「选择」重新选择私钥文件：',
      missingKeyPick: '选择',
      missingCredSaved: '凭据已保存',
      settingsOpen: '设置',
      settingsBack: '返回机器列表',
      settingsTabAi: 'AI 模型',
      settingsTabPrompt: 'Prompt',
      settingsTabFields: '自定义字段与脚本',
      settingsTabInjection: '上下文注入',
      promptTitle: '柔性 Prompt 拼装',
      promptHint: '固定流程由多段拼装而成，共用片段只保存一份；可编辑策略区追加在最后。下方只读展示当前模式的固定流程。',
      promptLoading: '正在加载 Prompt…',
      promptLoadFailed: '加载 Prompt 失败',
      promptComposedNote: '固定流程由 {count} 段拼装：共用片段只存一份，当前为「{mode}」模式。',
      promptFixedBadge: '固定 · 只读',
      promptPolicyBadge: '可编辑 · 追加在所有固定段之后',
      promptPolicyTitle: '可编辑策略区（所有模式共用，追加在末尾）',
      promptModeLocalInit: '本机 · 初始化',
      promptModeLocalUpdate: '本机 · 更新',
      promptModeRemoteInit: '远程 · 初始化',
      promptModeRemoteUpdate: '远程 · 更新',
      segCommon: '通用规则',
      segSourceLocal: '采集来源 · 本机',
      segSourceRemote: '采集来源 · 远程',
      segCredentialLocal: '凭据处理 · 本机',
      segCredentialRemote: '凭据处理 · 远程',
      segInitWorkflow: '初始化步骤',
      segUpdateWorkflow: '更新步骤',
      segRemoteRuntime: '远程连接信息（运行时注入）',
      scopeAll: '全模式共用',
      scopeAction: '按操作类型共用',
      scopeSource: '按来源共用',
      scopeRuntime: '运行时注入',
      detectFailed: '识别本机失败',
      detectedNotice: '已填入可识别的本机信息',
      settingsTitle: '机器上下文设置',
      openPanel: '打开机器上下文面板',
      settingsHostHint: '机器上下文面板的入口在左侧栏。取消固定后，在左侧栏底部的「更多」菜单里点「机器上下文」右侧的图钉即可重新固定。',
      settingsLoading: '正在加载模型配置…',
      settingsModelsLoading: '正在加载模型列表…',
      settingsAiTitle: 'AI 模型（用于翻译与初始化/更新会话）',
      settingsAiHint: '留空 provider / model 则跟随 DSH 宿主默认模型；API key 仍由 DSH 的 provider 凭据管理，本插件不保存密钥。',
      settingsProvider: 'Provider',
      settingsModel: 'Model',
      settingsFollowDefault: '跟随 DSH 默认模型',
      settingsDefaultNow: '当前 DSH 默认模型：{provider} / {model}',
      settingsDefaultUnknown: '当前没有可用的 DSH 默认模型',
      settingsPickProvider: '先选择 provider',
      settingsModelRequired: '请选择或填写模型',
      settingsNoModels: '这个 provider 没有返回模型列表，可直接输入 model',
      settingsSave: '保存模型配置',
      settingsSaved: '模型配置已保存',
      settingsInjectionTitle: '首步上下文注入',
      settingsInjectionHint: '每个会话首步只注入机器名与每台机器前若干个服务名作为索引；完整服务列表与字段仍由 machine_context 工具按需查询（all_services / find_service / services / get）。',
      settingsInjectionExample: '例：设为 2 时，有 5 个服务的机器显示为「A（a、b 等 5 个服务）」；设为 0 只显示服务数量；选「全部显示」则列出所有服务名。',
      settingsInjectionModeLabel: '每台机器的服务显示方式',
      settingsInjectionModeLimit: '限制个数',
      settingsInjectionModeAll: '全部显示',
      settingsInjectionLimitLabel: '最多显示的服务数',
      settingsInjectionLimitPlaceholder: '默认 2',
      settingsInjectionInvalid: '服务数必须是大于等于 0 的整数',
      settingsInjectionSave: '保存注入设置',
      settingsInjectionSaved: '注入设置已保存',
      policyTitle: '柔性策略区（可编辑）',
      policyHint: '固定流程由插件内置且不可编辑；这里只编辑策略与补充说明。非中文界面会按需由 AI 翻译基础版，保存后作为当前语言的用户覆盖版。',
      policyLoading: '正在加载策略区…',
      policySave: '保存策略区',
      policyReset: '恢复默认',
      policySaved: '策略区已保存',
      policyResetDone: '已恢复默认策略',
      policySourceBase: '来源：插件内置中文基础版',
      policySourceTranslated: '来源：AI 按需翻译的基础版（未保存为覆盖版）',
      policySourceOverride: '来源：当前语言的用户覆盖版',
      noModelConfigured: '没有可用的模型：请先配置 provider / model，或给 DSH 设置默认模型',
      fieldsTitle: '自定义字段与刚性采集脚本',
      fieldsHint: '只允许扩展自定义字段（内置字段保持稳定）。脚本在隔离 Worker 中运行，只能使用 ctx 提供的只读助手；必须定义 async function collect(ctx) 并返回字符串或 JSON。',
      fieldKey: '字段名（key）',
      fieldLabel: '显示名',
      fieldDescription: '说明（可选）',
      fieldScript: '采集脚本',
      fieldScriptPlaceholder: 'async function collect(ctx) {\n  // ctx.platform / ctx.hostname / ctx.os\n  // await ctx.execFile("lsblk", ["-J"])\n  // await ctx.readFile("/path")\n  return "值"\n}',
      fieldAdd: '添加自定义字段',
      fieldRemove: '移除',
      saveFields: '保存自定义字段',
      fieldsSaved: '自定义字段已保存',
      fieldsLoading: '正在加载自定义字段…',
      save: '保存',
      saved: '已保存',
      deleted: '已删除',
      delete: '删除',
      confirmDelete: '确认删除「{name}」',
      cancel: '取消',
      close: '关闭',
      loading: '正在加载…',
      retry: '重试',
      noName: '未命名机器',
      noHostname: '未填主机名',
      currentBadge: '本机',
      currentHost: '当前本机主机名：{hostname}',
      currentNotRegistered: '当前主机（{hostname}）尚未登记为本机',
      ambiguousCurrent: '有多台机器使用当前主机名 {hostname}，无法判断哪台是本机，请修正主机名。',
      dataFile: '数据文件：{path}',
      emptyTitle: '还没有登记任何机器',
      emptyBody: '点击左侧「新建」登记环境中的第一台机器。',
      emptyList: '还没有机器',
      newPlaceholder: '新建机器',
      newPlaceholderHint: '尚未保存',
      selectHint: '从左侧选择一台机器，或点击左侧「新建」。',
      errorLoad: '读取机器上下文失败',
      errorSave: '保存失败',
      errorDelete: '删除失败',
      errorReorder: '调整顺序失败',
      nameRequired: '机器名不能为空',
      discardConfirm: '当前机器有未保存的修改，确定放弃？',
      currentHostnameUnavailable: '当前主机名不可用，无法填入',
      sectionBasic: '基本信息',
      sectionHardware: '硬件与性能',
      sectionStorage: '存储设备',
      sectionNetwork: '网络与登录',
      sectionRules: '使用规则与文字说明',
      sectionCustom: '标签与自定义文字字段',
      fieldName: '机器名',
      fieldNamePh: '例如 A',
      fieldHostname: '系统主机名',
      fieldHostnameHint: '用来判断哪条记录是当前这台机器；只填系统主机名，不填显示名。',
      fillCurrent: '填入本机',
      fieldRole: '类型',
      fieldRoleCustom: '自定义类型',
      fieldRoleCustomPh: '例如 平板 / 开发板',
      fieldPurpose: '角色和用途',
      fieldPurposePh: '例如 日常开发机 / 家庭冷备份',
      fieldOs: '操作系统',
      fieldArch: '架构',
      fieldArchPh: '例如 x86_64 / arm64',
      fieldCpu: '处理器',
      fieldMemory: '内存',
      fieldGpu: '显卡',
      fieldPerformance: '性能定位',
      fieldStorage: '存储设备',
      fieldMount: '挂载点/名称',
      fieldStorageDevice: '设备名',
      fieldStorageModel: '硬盘型号',
      fieldCapacity: '容量',
      fieldMedia: '介质',
      fieldUsage: '用途定位',
      fieldAddresses: '地址',
      fieldAddrType: '类型',
      fieldAddrValue: '地址',
      fieldAddrValuePh: 'IP 或主机名',
      fieldAccess: '登录凭据',
      fieldProtocol: '协议',
      fieldPort: '端口',
      fieldUser: '用户名',
      fieldAuthType: '认证方式',
      fieldCredential: '凭据',
      accessAuthPassword: '密码（凭据引用）',
      accessAuthPrivateKey: '私钥文件',
      accessAuthAlias: 'SSH 别名',
      fieldKeyPath: '私钥路径',
      fieldKeyPathPh: '~/.ssh/id_ed25519',
      fieldKeyPathHint: '只记录私钥文件路径，不保存私钥内容；从 ~/.ssh 下选择，或手动填写 / 选择其它路径。',
      fieldAlias: '别名',
      fieldAuthRef: '凭据引用名',
      fieldAuthHint: '密码：凭据引用名只填名字（字母、数字、下划线且不能以数字开头，例如 SSH_LAPTOP），点右侧「设置」/「更新」把密码写入 DSH 凭据服务；私钥文件：只填本机私钥路径（如 ~/.ssh/id_ed25519），不保存私钥内容，路径无效会标红，点右侧「设置」/「更换」可从 ~/.ssh 选择或选文件；SSH 别名：填 ~/.ssh/config 里的别名，走本机 ssh-agent。',
      keyPickTitle: '选择 SSH 私钥',
      keyPickLocalList: '~/.ssh 下的私钥',
      keyPickEmpty: '~/.ssh 下没有找到私钥；可在下方手动填写路径，或点「选择文件…」从其它位置选。',
      keyPickCustom: '自定义路径',
      keyPickCustomPh: '~/.ssh/id_ed25519 或绝对路径',
      keyPickBrowse: '选择文件…',
      keyPickConfirm: '确定',
      keyPickUse: '使用',
      keyPickBrowsing: '正在打开文件选择框…',
      keyPickBrowseFailed: '无法打开文件选择框',
      keyPickInvalid: '私钥文件不存在或不是有效的 SSH 私钥',
      fieldAuthWarning: '不要在这里或对话里填明文密码、私钥、token。',
      fieldAuthConfigured: '凭据已配置',
      fieldAuthUnconfigured: '凭据未配置',
      credentialSet: '设置凭据',
      credentialUpdate: '更新凭据',
      credentialSetShort: '设置',
      credentialUpdateShort: '更新',
      credentialClear: '清除凭据',
      credentialUnknown: '凭据状态未知',
      credentialValuePh: '凭据值（只写入宿主凭据服务，不会存进机器数据）',
      credentialSaved: '凭据已保存到宿主凭据服务',
      credentialCleared: '凭据已清除',
      secretShow: '显示内容',
      secretHide: '隐藏内容',
      credentialConfirmClear: '确认清除「{ref}」？',
      credentialSourceSuffix: '（来源：{source}）',
      credentialUnavailable: '凭据服务不可用',
      errorCredential: '凭据操作失败',
      fieldPower: '电源与唤醒',
      fieldPowerPh: '例如 24h 在线 / 按需开机，WOL',
      fieldServices: '服务',
      fieldServiceName: '名称',
      fieldServiceKind: '类型',
      fieldServiceEndpoint: '入口',
      sectionServices: '服务',
      serviceAdd: '添加服务',
      serviceBack: '返回机器',
      serviceDetailTitle: '服务详情',
      serviceEmpty: '暂无服务',
      serviceMachineFirst: '请先保存机器，再添加服务',
      serviceNameRequired: '服务名不能为空',
      serviceDeleteConfirm: '确认删除服务「{name}」',
      fieldServiceProtocol: '协议',
      fieldServicePort: '端口',
      fieldServiceDescription: '描述',
      fieldServiceDescriptionPh: '这个服务是做什么的',
      fieldServiceUsage: '用法',
      fieldServiceUsagePh: '怎么调用、需要什么参数、示例',
      fieldServiceNotes: '注意事项',
      fieldServiceAuthMode: '凭据来源',
      serviceAuthModeNone: '未设置',
      serviceAuthModeInherit: '沿用机器的登录凭据',
      serviceAuthModeOwn: '服务单独凭据',
      fieldServiceAuthRef: '凭据引用名',
      fieldServiceAuthHint: '选「沿用机器的登录凭据」时使用该机器登录凭据里的引用名；选「服务单独凭据」时填写引用名并点输入框右侧「设置」或「更新」，只存引用名不存明文。',
      fieldServiceInheritHint: '将沿用机器「登录凭据」里的凭据引用名：{refs}',
      fieldServiceInheritEmpty: '将沿用机器「登录凭据」里的凭据（当前机器还没有配置登录凭据）',
      fieldServiceCustom: '服务自定义文字字段',
      fieldNotes: '注意事项',
      fieldForbidden: '禁区',
      fieldConfirm: '操作前需确认',
      fieldMaintenance: '维护说明',
      fieldTags: '标签',
      fieldTagsPh: '用逗号分隔',
      fieldCustom: '自定义文字字段',
      fieldCustomKey: '字段名（key）',
      fieldCustomText: '内容',
      addCustom: '添加自定义字段',
      addRow: '添加一行',
      removeRow: '删除这一行',
      listEmpty: '暂无，点击下方按钮添加',
      optionNone: '未设置',
      roleLocal: '个人机',
      roleLaptop: '笔记本',
      roleWorkstation: '工作站',
      roleServer: '服务器',
      roleNas: 'NAS',
      roleRouter: '路由器',
      roleOther: '其他（自定义）',
      perfMain: '主力',
      perfNormal: '普通',
      perfWeak: '弱机',
      mediaNvme: 'NVMe SSD',
      mediaSsd: 'SSD',
      mediaHdd: '机械硬盘',
      mediaSmr: 'SMR 叠瓦盘',
      mediaNetwork: '网络存储',
      mediaOther: '其他',
      addrLan: '局域网',
      addrVpn: 'VPN',
      addrPublic: '公网',
      addrDomain: '域名',
      addrOther: '其他',
      protoSsh: 'SSH',
      protoSmb: 'SMB',
      protoRdp: 'RDP',
      protoHttp: 'HTTP',
      protoWebdav: 'WebDAV',
      protoOther: '其他',
      landropButton: '局域网共享',
      landropTitle: '局域网共享',
      landropPickMachinesTitle: '局域网共享 · 选择要发送的机器',
      landropPickDevicesTitle: '局域网共享 · 选择接收设备',
      landropNext: '下一步',
      landropNextWithCount: '下一步（已选 {count} 台）',
      landropBack: '上一步',
      landropSelectedSummary: '将发送 {count} 台机器：{names}',
      landropReceiveTitle: '本机接收',
      landropReceiveButton: '本机接收',
      landropReceiveToggle: '允许局域网设备发现并投送',
      landropReceiveHint: '默认关闭；开启后 5 分钟内可被发现并接收，到时间自动关闭，中途可随时关闭。陌生设备投送会弹窗确认，已信任设备自动接收并按主机名合并到本机（自动备份，不含任何密码/私钥值）。',
      landropFingerprint: '本机设备指纹：{fp}',
      landropListeningOk: '接收服务运行中',
      landropListeningOkWithTime: '接收服务运行中 · {time} 后自动关闭',
      landropStarting: '正在开启接收服务…',
      landropListeningOff: '接收已关闭（仍可主动发送）',
      landropListeningError: '接收服务启动失败：{msg}',
      landropTrustedTitle: '已信任设备',
      landropBlockedTitle: '已拉黑设备',
      landropNone: '无',
      landropRemove: '移除',
      landropUnblock: '取消拉黑',
      landropDevicesTitle: '附近的 DSH 设备',
      landropScanning: '正在搜索局域网设备…',
      landropScanningShort: '搜索中…',
      landropRescan: '重新搜索',
      landropNoDevices: '没有发现设备：请确认对方 DSH 已开启本机接收、在同一局域网，且防火墙允许 UDP 53539。',
      landropDevicesHint: '勾选要发送到的设备（可多选）。',
      landropManualLabel: '手动查找设备',
      landropManualPh: '192.168.5.20 或 IP:端口',
      landropManualGo: '查找',
      landropManualInvalid: '请输入正确的设备地址',
      landropDeviceMeta: '{name} · {hostname} · {address} · 指纹 {fp}',
      landropMachinesTitle: '要发送的机器',
      landropSelectAll: '全选',
      landropSend: '发送',
      landropSending: '正在发送…',
      landropSendHint: '只发送所选机器记录，不含密码/私钥值，也不含插件设置；接收方按主机名增量合并并自动备份。',
      landropNeedDevices: '请至少选择一台接收设备',
      landropNeedMachines: '请至少选择一台要发送的机器',
      landropSendFailed: '发送失败',
      landropJobTitle: '发送结果',
      landropRecentTitle: '最近接收',
      landropRecentNone: '暂无接收记录',
      landropRecentItem: '{time} · 来自 {name} · {count} 条 · {kind}',
      landropKindAuto: '自动',
      landropKindManual: '手动',
      landropStatusPending: '等待发送',
      landropStatusWaiting: '等待对方确认…',
      landropStatusAccepted: '已接收',
      landropStatusRejected: '对方拒绝',
      landropStatusBlocked: '已被拉黑',
      landropStatusTimeout: '等待确认超时',
      landropStatusFailed: '发送失败',
      landropStatusDuplicate: '重复请求',
      landropStatusInvalid: '校验失败',
      landropIncomingTitle: '局域网投送请求',
      landropIncomingFrom: '来自 {name}（{hostname}，{address}）',
      landropIncomingFingerprint: '设备指纹：{fp}',
      landropIncomingMachines: '将接收 {count} 台机器记录（按主机名合并）：',
      landropIncomingMachineNew: '新增',
      landropIncomingMachineUpdate: '更新',
      landropIncomingConflicts: '名称冲突：{list}',
      landropIncomingHint: '两种「接收」都会先自动备份本机原数据，再把对方机器记录按主机名合并到本机（新机器新增、同主机名机器更新；不包含任何密码/私钥值）。区别只在是否信任设备：选「接收」不记住该设备，下次发送仍会询问；选「接收并信任」会把它加入已信任列表，以后它发来的投送自动接收并合并。',
      landropAcceptMerge: '接收',
      landropAcceptTrust: '接收并信任',
      landropReject: '拒绝',
      landropRejectBlock: '拒绝并拉黑',
      landropAutoNotice: '已自动接收来自 {name} 的机器上下文（{count} 条，已合并并备份）',
      landropManualNotice: '已接收来自 {name} 的机器上下文（{count} 条，已合并并备份）',
      landropActionFailed: '处理失败',
      windowsAuxButton: 'Windows 辅助',
      windowsAuxTitle: 'Windows 辅助',
      windowsAuxHint: '这台 Windows 的常用辅助工具。',
      windowsAuxLoading: '正在检查…',
      windowsAuxLoadFailed: '读取 Windows 辅助状态失败',
      windowsAuxInstallStartFailed: '启动安装失败',
      windowsAuxSshUnsupported: 'Windows 辅助只在这台主机是 Windows 时可用',
      windowsSshInstallTitle: '本机 SSH 安装',
      windowsSshInstallDesc: '安装并启用 OpenSSH Server，让其他机器可以通过 SSH 连接这台电脑。',
      windowsSshStateRunning: 'SSH 服务运行中',
      windowsSshStateRunningListening: 'SSH 服务运行中，22 端口正在监听',
      windowsSshStateStopped: 'SSH 服务已安装但未运行',
      windowsSshStateAbsent: '尚未安装 OpenSSH Server',
      windowsSshStateUnknown: 'SSH 服务状态未知',
      windowsSshInstallAction: '一键安装',
      windowsSshRepairAction: '重新安装 / 修复',
      windowsSshInstallingAction: '安装中…',
      windowsSshUacHint: '点击后会弹出 UAC 授权窗口，请点「是」；安装期间不要关闭该窗口，完成后结果会显示在这里。',
      windowsAuxLoginTitle: '如何从其他机器登录这台 Windows',
      windowsAuxLoginConnectHint: '确认上方显示 SSH 服务正在运行，然后在另一台机器的终端里运行（默认端口 22）：',
      windowsAuxLoginCommandFallback: 'ssh <Windows 用户名>@<本机局域网 IP>',
      windowsAuxLoginCurrentUser: '本机当前账户名：{user}（SSH 命令里的用户名就用它）。',
      windowsAuxLoginAccountTitle: 'SSH 用户名和密码取决于 Windows 账户类型',
      windowsAuxLoginMicrosoftTitle: '用 Microsoft 账户登录 Windows',
      windowsAuxLoginMicrosoftText: 'SSH 用户名填本机账户名（whoami 输出的反斜杠后那一段）；密码填 Microsoft 账户密码，不是 Windows Hello PIN。',
      windowsAuxLoginLocalTitle: '没有登录 Microsoft 账户（本地账户）',
      windowsAuxLoginLocalText: 'SSH 用户名和密码都填这台 Windows 的本地账户凭据（用户名同样是 whoami 反斜杠后那一段），不是 Windows Hello PIN。',
      windowsAuxLoginKeyTitle: '改用公钥登录（适合自动连接）',
      windowsAuxLoginKeyText: '把另一台机器的 ~/.ssh/id_*.pub 内容加入本机授权文件：管理员账户是 C:\\ProgramData\\ssh\\administrators_authorized_keys，普通账户是 %USERPROFILE%\\.ssh\\authorized_keys。之后该机器用对应私钥即可免密登录。',
      windowsAuxLoginNote: '密码只在终端提示符里由本人输入，不要写进脚本、命令行参数或聊天记录。如果 Microsoft 账户密码被拒，先确认输入的不是 PIN；无密码或只配置了通行密钥的账户无法使用 SSH 密码登录，请改用公钥。',
      windowsAuxJobDone: '安装完成，SSH 服务已就绪',
      windowsAuxJobCancelled: '已取消管理员授权，未做任何更改',
      windowsAuxJobFailed: '安装失败',
      windowsAuxPhaseWaitingAdmin: '正在请求管理员权限（请在 UAC 弹窗点「是」）…',
      windowsAuxPhaseDownload: '正在下载并校验 OpenSSH 安装包…',
      windowsAuxPhaseInstall: '正在安装 OpenSSH 到 Program Files…',
      windowsAuxPhaseService: '正在注册并启动 sshd 服务…',
      windowsAuxPhaseFirewall: '正在放行防火墙 TCP 22…',
      windowsAuxPhaseKeys: '正在写入登录公钥…',
      windowsAuxPhaseVerify: '正在自检…',
      windowsAuxPhaseDone: '安装完成',
      windowsAuxPhaseFailed: '安装失败',
      windowsAuxPhaseUnknown: '正在处理…',
    }

    const en = {
      panel: 'Machine context',
      title: 'Machine context',
      subtitle: 'Manage each machine’s hardware, storage, and usage rules across the environment',
      machines: 'Machines',
      dragSort: 'Drag to reorder',
      refresh: 'Refresh',
      add: 'New',
      initLocal: 'Initialize record from this machine',
      updateLocal: 'Update record from this machine',
      initRemote: 'Initialize record from remote machine',
      updateRemote: 'Update record from remote machine',
      initRemoteBusy: 'Connecting and collecting…',
      updateRemoteBusy: 'Connecting and collecting…',
      remoteInitTitle: 'Initialize record from remote machine',
      remoteUpdateTitle: 'Update record from remote machine',
      remoteMethod: 'Login method',
      remoteMethodSsh: 'SSH',
      remoteHost: 'Host',
      remoteHostPh: 'e.g. 192.168.1.22 or hostname',
      remotePort: 'Port',
      remoteUser: 'User',
      remoteAuthType: 'Authentication',
      remoteAuthPassword: 'Password',
      remoteAuthKeyFile: 'Local ~/.ssh private key',
      remoteAuthPrivateKey: 'Enter private key manually',
      remoteAuthAgent: 'SSH agent / alias',
      remotePassword: 'SSH password',
      remotePrivateKey: 'SSH private key content (PEM / OpenSSH)',
      remoteKeySelect: 'Choose a local private key',
      remoteNoLocalKeys: 'No usable private keys found under ~/.ssh; enter a custom path or choose a file below, or use a password / SSH agent.',
      remoteKeyCustom: 'Custom private-key path (optional; takes precedence)',
      remoteKeyChooseFile: 'Choose file…',
      remoteKeyEncryptedHint: 'This key is passphrase-protected; non-interactive remote collection cannot ask for the passphrase. Use SSH agent / alias or an unencrypted key.',
      remoteKeyEncryptedSuffix: ' (passphrase-protected)',
      remoteKeyHint: 'Enter the SSH private key held on this machine; its matching public key must already be in the remote ~/.ssh/authorized_keys. You can also use the local ssh-agent or a ~/.ssh/config alias.',
      remoteAlias: 'SSH alias (~/.ssh/config)',
      remoteAliasHint: 'When an alias is set it takes precedence; otherwise host / port / user with the local ssh-agent are used.',
      remoteCredentialHint: 'The credential stays in plugin memory only during this probe and never enters the AI conversation; after collection a password asks whether to save it to the DSH credential service, while a local private key only records its path and never stores the key content.',
      remoteWindowsHint: 'For Windows targets, enable the OpenSSH Server optional feature and allow the SSH port first.',
      remoteStart: 'Start collecting',
      remoteStarting: 'Connecting and collecting…',
      remoteFormInvalid: 'Fill in the required host and credential fields',
      remoteUpdateNeedsSaved: 'Remote update needs a saved record; save the record first',
      remoteUpdateReuseError: 'Could not reuse the saved SSH login; please fill in the remote connection form',
      initLocalBusy: 'Starting initialization session…',
      updateLocalBusy: 'Starting update session…',
      sessionStarted: 'Started “{title}” in a new session (default workspace); confirm and save there with the AI',
      sessionStartFailed: 'Failed to start session',
      updateNeedsLocal: 'This host is not registered as a machine record; initialize a record from this machine or create a new machine first',
      exportButton: 'Export',
      importButton: 'Import',
      exportDone: 'Machine context exported',
      exportFailed: 'Export failed',
      importFailed: 'Import failed',
      importInvalidFile: 'File is not valid JSON',
      importPreviewTitle: 'Import machine context',
      importSource: 'Exported from: {from}',
      importExportedAt: 'Exported at: {time}',
      importMachines: 'Machine records ({count})',
      importMode: 'Import mode',
      importModeOverwrite: 'Overwrite (replace all)',
      importModeOverwriteHint: 'Replace the current machine context with the records in this file; current data is backed up automatically.',
      importModeMerge: 'Merge incrementally (by hostname)',
      importModeMergeHint: 'Match by real hostname: existing records with the same hostname are updated, new ones appended, other local records kept.',
      importKeepRefs: 'Keep imported credential refs, SSH aliases and private-key paths',
      importKeepRefsHint: 'Kept by default (recommended): ref names, aliases and private-key paths come with the record so machines can reuse the same refs and key paths; missing refs or invalid paths are marked in red with one-click setup. Uncheck to clear all three on import.',
      importLocalFound: 'This machine found in file: {name} ({hostname})',
      importLocalMissing: 'No record for this machine ({hostname}) in the file; the existing local record will be kept.',
      importLocalMissingNoExisting: 'No record for this machine ({hostname}) in the file, and this machine has no local record yet.',
      importExistingWarning: '{count} machine records already exist; overwrite import will replace them.',
      importMergeSummary: 'Incremental import will match {matched} existing records and add {added} new ones.',
      importNameConflicts: 'Name conflicts: {list}',
      importSettings: 'Plugin settings included: {fields} custom fields, {locales} policy overrides, AI config: {ai}',
      importSettingsNone: 'File has no plugin settings; local settings stay unchanged',
      importSettingsAiNone: 'follow DSH default',
      importCredentials: 'Credential refs check ({count})',
      importNoCredentials: 'No credential refs in this file',
      importCredConfigured: 'configured locally',
      importCredMissing: 'not configured locally',
      importKeyPaths: 'Private-key path check ({count})',
      importNoKeyPaths: 'No private-key paths in this file',
      importKeyPathValid: 'available locally',
      importKeyPathInvalid: 'invalid locally',
      importKeyPathUnknown: 'not checked',
      importConfirm: 'Confirm import',
      importImporting: 'Importing…',
      importSuccess: 'Imported; {count} machine records now',
      importPreservedLocal: '; the file had no local record, so the existing local record was preserved',
      importBackup: 'Original data backed up to {path}',
      missingCredTitle: 'Credential items need attention',
      missingCredHint: 'Machine “{name}” references these credential refs that do not exist in this machine’s DSH credential service. Configure them before using the related features:',
      missingCredUnavailable: 'This profile has no credential service, so credentials cannot be set here.',
      missingCredSave: 'Save credential',
      missingCredLater: 'Later',
      missingCredFab: '⚠ {count} credential refs not configured',
      missingKeyPathFab: '⚠ {count} invalid private-key paths',
      missingCredFabAll: '⚠ {count} credential items need attention',
      missingKeyHint: 'These private-key paths referenced by “{name}” are not usable on this machine; click Choose to pick a private key:',
      missingKeyPick: 'Choose',
      missingCredSaved: 'Credential saved',
      settingsOpen: 'Settings',
      settingsBack: 'Back to machines',
      settingsTabAi: 'AI model',
      settingsTabPrompt: 'Prompt',
      settingsTabFields: 'Custom fields & scripts',
      settingsTabInjection: 'Context injection',
      promptTitle: 'Flexible prompt composition',
      promptHint: 'The fixed flow is assembled from reusable segments, each stored once; the editable policy is appended at the end. The current mode is shown read-only below.',
      promptLoading: 'Loading prompt…',
      promptLoadFailed: 'Failed to load prompt',
      promptComposedNote: 'The fixed flow is assembled from {count} segments; shared segments are stored once. Current mode: “{mode}”.',
      promptFixedBadge: 'Fixed · read-only',
      promptPolicyBadge: 'Editable · appended after all fixed segments',
      promptPolicyTitle: 'Editable policy (shared by all modes, appended at the end)',
      promptModeLocalInit: 'Local · initialize',
      promptModeLocalUpdate: 'Local · update',
      promptModeRemoteInit: 'Remote · initialize',
      promptModeRemoteUpdate: 'Remote · update',
      segCommon: 'Common rules',
      segSourceLocal: 'Source · local',
      segSourceRemote: 'Source · remote',
      segCredentialLocal: 'Credentials · local',
      segCredentialRemote: 'Credentials · remote',
      segInitWorkflow: 'Initialize steps',
      segUpdateWorkflow: 'Update steps',
      segRemoteRuntime: 'Remote connection (runtime)',
      scopeAll: 'Shared by all',
      scopeAction: 'Shared by action',
      scopeSource: 'Shared by source',
      scopeRuntime: 'Runtime injected',
      detectFailed: 'Failed to detect this machine',
      detectedNotice: 'Filled in all detectable local facts',
      settingsTitle: 'Machine context settings',
      openPanel: 'Open machine context panel',
      settingsHostHint: 'The machine context panel entry lives in the left sidebar. If you unpinned it, click the pin icon beside “Machine context” in the “More” menu at the bottom of the sidebar to bring it back.',
      settingsLoading: 'Loading model settings…',
      settingsModelsLoading: 'Loading models…',
      settingsAiTitle: 'AI model (for translation and setup/update sessions)',
      settingsAiHint: 'Leave provider / model empty to follow the DSH default model. API keys stay in DSH provider credentials; this plugin stores no secrets.',
      settingsProvider: 'Provider',
      settingsModel: 'Model',
      settingsFollowDefault: 'Follow DSH default model',
      settingsDefaultNow: 'Current DSH default model: {provider} / {model}',
      settingsDefaultUnknown: 'No DSH default model is available',
      settingsPickProvider: 'Pick a provider first',
      settingsModelRequired: 'Choose or enter a model',
      settingsNoModels: 'This provider returned no model list; type the model id directly',
      settingsSave: 'Save model settings',
      settingsSaved: 'Model settings saved',
      settingsInjectionTitle: 'First-step context injection',
      settingsInjectionHint: 'Each session starts with only an index: machine names plus up to a limited number of service names per machine. Full service lists and fields are still fetched on demand via the machine_context tool (all_services / find_service / services / get).',
      settingsInjectionExample: 'Example: with 2, a machine with 5 services renders as “A (a, b, ... 5 services total)”; with 0 only the count is shown; “Show all” lists every service name.',
      settingsInjectionModeLabel: 'Service display per machine',
      settingsInjectionModeLimit: 'Limit count',
      settingsInjectionModeAll: 'Show all',
      settingsInjectionLimitLabel: 'Max services shown',
      settingsInjectionLimitPlaceholder: 'Default 2',
      settingsInjectionInvalid: 'Service count must be an integer >= 0',
      settingsInjectionSave: 'Save injection settings',
      settingsInjectionSaved: 'Injection settings saved',
      policyTitle: 'Editable policy section',
      policyHint: 'The fixed flow is built into the plugin and cannot be edited; only policies and extra guidance live here. Non-Chinese locales translate the base on demand and save edits as a user override for that language.',
      policyLoading: 'Loading policy…',
      policySave: 'Save policy',
      policyReset: 'Reset to default',
      policySaved: 'Policy saved',
      policyResetDone: 'Reset to default policy',
      policySourceBase: 'Source: built-in Chinese base',
      policySourceTranslated: 'Source: AI-translated base on demand (not saved as override)',
      policySourceOverride: 'Source: user override for this language',
      noModelConfigured: 'No model available: configure provider / model or set a DSH default model',
      fieldsTitle: 'Custom fields and rigid collector scripts',
      fieldsHint: 'Only custom fields can be added; built-in fields stay stable. Scripts run in an isolated Worker with read-only ctx helpers; define async function collect(ctx) returning a string or JSON.',
      fieldKey: 'Key',
      fieldLabel: 'Label',
      fieldDescription: 'Description (optional)',
      fieldScript: 'Collector script',
      fieldScriptPlaceholder: 'async function collect(ctx) {\n  // ctx.platform / ctx.hostname / ctx.os\n  // await ctx.execFile("lsblk", ["-J"])\n  // await ctx.readFile("/path")\n  return "value"\n}',
      fieldAdd: 'Add custom field',
      fieldRemove: 'Remove',
      saveFields: 'Save custom fields',
      fieldsSaved: 'Custom fields saved',
      fieldsLoading: 'Loading custom fields…',
      save: 'Save',
      saved: 'Saved',
      deleted: 'Deleted',
      delete: 'Delete',
      confirmDelete: 'Confirm delete “{name}”',
      cancel: 'Cancel',
      close: 'Close',
      loading: 'Loading…',
      retry: 'Retry',
      noName: 'Unnamed machine',
      noHostname: 'No hostname',
      currentBadge: 'This machine',
      currentHost: 'Current hostname: {hostname}',
      currentNotRegistered: 'This host ({hostname}) is not registered yet',
      ambiguousCurrent: 'Several machines use the current hostname {hostname}; cannot tell which is this machine. Fix the hostnames.',
      dataFile: 'Data file: {path}',
      emptyTitle: 'No machines registered yet',
      emptyBody: 'Click “New” on the left to register the first machine in the environment.',
      emptyList: 'No machines',
      newPlaceholder: 'New machine',
      newPlaceholderHint: 'Not saved yet',
      selectHint: 'Pick a machine on the left, or click “New”.',
      errorLoad: 'Failed to load machine context',
      errorSave: 'Save failed',
      errorDelete: 'Delete failed',
      errorReorder: 'Reorder failed',
      nameRequired: 'Machine name is required',
      discardConfirm: 'You have unsaved changes. Discard them?',
      currentHostnameUnavailable: 'Current hostname is unavailable',
      sectionBasic: 'Basics',
      sectionHardware: 'Hardware and performance',
      sectionStorage: 'Storage',
      sectionNetwork: 'Network and login',
      sectionRules: 'Rules and notes',
      sectionCustom: 'Tags and custom text fields',
      fieldName: 'Name',
      fieldNamePh: 'e.g. A',
      fieldHostname: 'Hostname',
      fieldHostnameHint: 'Used to recognize this machine; enter the system hostname, not the display name.',
      fillCurrent: 'Use this machine',
      fieldRole: 'Type',
      fieldRoleCustom: 'Custom type',
      fieldRoleCustomPh: 'e.g. tablet / dev board',
      fieldPurpose: 'Role and purpose',
      fieldPurposePh: 'e.g. daily development machine / home cold backup',
      fieldOs: 'Operating system',
      fieldArch: 'Architecture',
      fieldArchPh: 'e.g. x86_64 / arm64',
      fieldCpu: 'CPU',
      fieldMemory: 'Memory',
      fieldGpu: 'GPU',
      fieldPerformance: 'Performance class',
      fieldStorage: 'Storage devices',
      fieldMount: 'Mount / name',
      fieldStorageDevice: 'Device',
      fieldStorageModel: 'Drive model',
      fieldCapacity: 'Capacity',
      fieldMedia: 'Media',
      fieldUsage: 'Usage',
      fieldAddresses: 'Addresses',
      fieldAddrType: 'Type',
      fieldAddrValue: 'Address',
      fieldAddrValuePh: 'IP or hostname',
      fieldAccess: 'Login credentials',
      fieldProtocol: 'Protocol',
      fieldPort: 'Port',
      fieldUser: 'User',
      fieldAuthType: 'Auth method',
      fieldCredential: 'Credential',
      accessAuthPassword: 'Password (credential ref)',
      accessAuthPrivateKey: 'Private key file',
      accessAuthAlias: 'SSH alias',
      fieldKeyPath: 'Private key path',
      fieldKeyPathPh: '~/.ssh/id_ed25519',
      fieldKeyPathHint: 'Only the private-key file path is stored, never the key content; pick one under ~/.ssh or enter / choose another path.',
      fieldAlias: 'Alias',
      fieldAuthRef: 'Credential ref',
      fieldAuthHint: 'Password: the credential ref is only a name (letters, digits, underscores, not starting with a digit; e.g. SSH_LAPTOP); click Set / Update at the right to store the password in the DSH credential service. Private key file: only the local private-key path is stored (e.g. ~/.ssh/id_ed25519), never the key content; an invalid path is marked in red, and Set / Replace opens the ~/.ssh key list or a file chooser. SSH alias: a ~/.ssh/config alias used with the local ssh-agent.',
      keyPickTitle: 'Choose SSH private key',
      keyPickLocalList: 'Private keys under ~/.ssh',
      keyPickEmpty: 'No private keys found under ~/.ssh; type a path below or click “Choose file…” to pick one elsewhere.',
      keyPickCustom: 'Custom path',
      keyPickCustomPh: '~/.ssh/id_ed25519 or an absolute path',
      keyPickBrowse: 'Choose file…',
      keyPickConfirm: 'OK',
      keyPickUse: 'Use',
      keyPickBrowsing: 'Opening file chooser…',
      keyPickBrowseFailed: 'Could not open file chooser',
      keyPickInvalid: 'Private key file does not exist or is not a valid SSH private key',
      fieldAuthWarning: 'Never enter a password, private key, or token here or in chat.',
      fieldAuthConfigured: 'Credential configured',
      fieldAuthUnconfigured: 'Credential not configured',
      credentialSet: 'Set credential',
      credentialUpdate: 'Update credential',
      credentialSetShort: 'Set',
      credentialUpdateShort: 'Update',
      credentialClear: 'Clear credential',
      credentialUnknown: 'Credential status unknown',
      credentialValuePh: 'Credential value (stored only in the host credential service, never in machine data)',
      credentialSaved: 'Credential saved to the host credential service',
      credentialCleared: 'Credential cleared',
      secretShow: 'Show content',
      secretHide: 'Hide content',
      credentialConfirmClear: 'Confirm clearing “{ref}”?',
      credentialSourceSuffix: ' (source: {source})',
      credentialUnavailable: 'Credential service unavailable',
      errorCredential: 'Credential operation failed',
      fieldPower: 'Power and wake',
      fieldPowerPh: 'e.g. always on / on demand, WOL',
      fieldServices: 'Services',
      fieldServiceName: 'Name',
      fieldServiceKind: 'Kind',
      fieldServiceEndpoint: 'Endpoint',
      sectionServices: 'Services',
      serviceAdd: 'Add service',
      serviceBack: 'Back to machine',
      serviceDetailTitle: 'Service details',
      serviceEmpty: 'No services yet',
      serviceMachineFirst: 'Save the machine first before adding services',
      serviceNameRequired: 'Service name is required',
      serviceDeleteConfirm: 'Confirm delete service “{name}”',
      fieldServiceProtocol: 'Protocol',
      fieldServicePort: 'Port',
      fieldServiceDescription: 'Description',
      fieldServiceDescriptionPh: 'What this service is for',
      fieldServiceUsage: 'Usage',
      fieldServiceUsagePh: 'How to call it, parameters, examples',
      fieldServiceNotes: 'Notes',
      fieldServiceAuthMode: 'Credential source',
      serviceAuthModeNone: 'Not set',
      serviceAuthModeInherit: 'Use the machine login credential',
      serviceAuthModeOwn: 'Service-specific credential',
      fieldServiceAuthRef: 'Credential ref',
      fieldServiceAuthHint: '“Use the machine login credential” reuses credential refs from the machine login credentials; “Service-specific credential” stores its own ref below — click Set or Update at the right of the field; only the ref name, never a secret.',
      fieldServiceInheritHint: 'Reuses credential refs from the machine login credentials: {refs}',
      fieldServiceInheritEmpty: 'Reuses the machine login credential (this machine has no login credential refs yet)',
      fieldServiceCustom: 'Service custom text fields',
      fieldNotes: 'Notes',
      fieldForbidden: 'Forbidden',
      fieldConfirm: 'Confirm before',
      fieldMaintenance: 'Maintenance',
      fieldTags: 'Tags',
      fieldTagsPh: 'comma-separated',
      fieldCustom: 'Custom text fields',
      fieldCustomKey: 'Key',
      fieldCustomText: 'Text',
      addCustom: 'Add custom field',
      addRow: 'Add row',
      removeRow: 'Remove row',
      listEmpty: 'None yet; add one below',
      optionNone: 'Not set',
      roleLocal: 'Personal',
      roleLaptop: 'Laptop',
      roleWorkstation: 'Workstation',
      roleServer: 'Server',
      roleNas: 'NAS',
      roleRouter: 'Router',
      roleOther: 'Other (custom)',
      perfMain: 'Primary',
      perfNormal: 'Normal',
      perfWeak: 'Low-power',
      mediaNvme: 'NVMe SSD',
      mediaSsd: 'SSD',
      mediaHdd: 'Hard disk',
      mediaSmr: 'SMR drive',
      mediaNetwork: 'Network storage',
      mediaOther: 'Other',
      addrLan: 'LAN',
      addrVpn: 'VPN',
      addrPublic: 'Public',
      addrDomain: 'Domain',
      addrOther: 'Other',
      protoSsh: 'SSH',
      protoSmb: 'SMB',
      protoRdp: 'RDP',
      protoHttp: 'HTTP',
      protoWebdav: 'WebDAV',
      protoOther: 'Other',
      landropButton: 'LAN share',
      landropTitle: 'LAN share',
      landropPickMachinesTitle: 'LAN share · Choose machines',
      landropPickDevicesTitle: 'LAN share · Choose devices',
      landropNext: 'Next',
      landropNextWithCount: 'Next ({count} selected)',
      landropBack: 'Back',
      landropSelectedSummary: 'Sending {count} machines: {names}',
      landropReceiveTitle: 'Receive on this machine',
      landropReceiveButton: 'Receiving',
      landropReceiveToggle: 'Allow LAN devices to discover and send to this machine',
      landropReceiveHint: 'Off by default; once enabled it stays discoverable and receives for 5 minutes, then turns off automatically (you can turn it off earlier). Drops from unknown devices ask for confirmation; trusted devices are accepted automatically and merged by hostname (with backup; no passwords or private keys).',
      landropFingerprint: 'Device fingerprint: {fp}',
      landropListeningOk: 'Receiver is listening',
      landropListeningOkWithTime: 'Receiver is listening · auto-closes in {time}',
      landropStarting: 'Starting receiver…',
      landropListeningOff: 'Receiving is off (sending still works)',
      landropListeningError: 'Receiver failed to start: {msg}',
      landropTrustedTitle: 'Trusted devices',
      landropBlockedTitle: 'Blocked devices',
      landropNone: 'None',
      landropRemove: 'Remove',
      landropUnblock: 'Unblock',
      landropDevicesTitle: 'Nearby DSH devices',
      landropScanning: 'Searching LAN devices…',
      landropScanningShort: 'Searching…',
      landropRescan: 'Search again',
      landropNoDevices: 'No devices found: make sure the other DSH has receiving enabled, is on the same LAN, and the firewall allows UDP 53539.',
      landropDevicesHint: 'Select one or more target devices.',
      landropManualLabel: 'Manual lookup',
      landropManualPh: '192.168.5.20 or IP:port',
      landropManualGo: 'Look up',
      landropManualInvalid: 'Enter a valid device address',
      landropDeviceMeta: '{name} · {hostname} · {address} · fingerprint {fp}',
      landropMachinesTitle: 'Machines to send',
      landropSelectAll: 'Select all',
      landropSend: 'Send',
      landropSending: 'Sending…',
      landropSendHint: 'Sends only the selected machine records; no passwords/private keys and no plugin settings. The receiver merges by hostname and backs up first.',
      landropNeedDevices: 'Select at least one target device',
      landropNeedMachines: 'Select at least one machine to send',
      landropSendFailed: 'Send failed',
      landropJobTitle: 'Send results',
      landropRecentTitle: 'Recent receives',
      landropRecentNone: 'No recent receives',
      landropRecentItem: '{time} · from {name} · {count} records · {kind}',
      landropKindAuto: 'auto',
      landropKindManual: 'manual',
      landropStatusPending: 'Queued',
      landropStatusWaiting: 'Waiting for confirmation…',
      landropStatusAccepted: 'Accepted',
      landropStatusRejected: 'Rejected',
      landropStatusBlocked: 'Blocked',
      landropStatusTimeout: 'Timed out',
      landropStatusFailed: 'Failed',
      landropStatusDuplicate: 'Duplicate request',
      landropStatusInvalid: 'Verification failed',
      landropIncomingTitle: 'LAN drop request',
      landropIncomingFrom: 'From {name} ({hostname}, {address})',
      landropIncomingFingerprint: 'Device fingerprint: {fp}',
      landropIncomingMachines: 'Receiving {count} machine records (merge by hostname):',
      landropIncomingMachineNew: 'new',
      landropIncomingMachineUpdate: 'update',
      landropIncomingConflicts: 'Name conflicts: {list}',
      landropIncomingHint: 'Both accept options first back up the local data, then merge the sender’s machine records into this machine by hostname (new machines are added, machines with a matching hostname are updated; no passwords or private keys are included). The only difference is trust: “Accept” does not remember the device and asks again next time; “Accept and trust” adds it to the trusted list, and future drops from it are accepted and merged automatically.',
      landropAcceptMerge: 'Accept',
      landropAcceptTrust: 'Accept and trust',
      landropReject: 'Reject',
      landropRejectBlock: 'Reject and block',
      landropAutoNotice: 'Auto-received machine context from {name} ({count} records; merged and backed up)',
      landropManualNotice: 'Received machine context from {name} ({count} records; merged and backed up)',
      landropActionFailed: 'Action failed',
      windowsAuxButton: 'Windows tools',
      windowsAuxTitle: 'Windows tools',
      windowsAuxHint: 'Handy tools for this Windows machine.',
      windowsAuxLoading: 'Checking…',
      windowsAuxLoadFailed: 'Failed to load Windows tools status',
      windowsAuxInstallStartFailed: 'Failed to start installation',
      windowsAuxSshUnsupported: 'Windows tools are only available when the host is Windows',
      windowsSshInstallTitle: 'Install local SSH',
      windowsSshInstallDesc: 'Install and enable OpenSSH Server so other machines can connect to this PC over SSH.',
      windowsSshStateRunning: 'SSH service is running',
      windowsSshStateRunningListening: 'SSH service is running; port 22 is listening',
      windowsSshStateStopped: 'SSH service is installed but not running',
      windowsSshStateAbsent: 'OpenSSH Server is not installed yet',
      windowsSshStateUnknown: 'SSH service status is unknown',
      windowsSshInstallAction: 'Install',
      windowsSshRepairAction: 'Reinstall / repair',
      windowsSshInstallingAction: 'Installing…',
      windowsSshUacHint: 'A UAC prompt will appear; click "Yes". Keep this window open while it installs; the result is shown here when finished.',
      windowsAuxLoginTitle: 'How to sign in to this Windows PC from another machine',
      windowsAuxLoginConnectHint: 'Make sure the SSH service above is running, then run this in a terminal on the other machine (default port 22):',
      windowsAuxLoginCommandFallback: 'ssh <Windows username>@<this PC LAN IP>',
      windowsAuxLoginCurrentUser: 'Current account name on this PC: {user} (use it as the SSH username).',
      windowsAuxLoginAccountTitle: 'The SSH username and password depend on the Windows account type',
      windowsAuxLoginMicrosoftTitle: 'Signed in to Windows with a Microsoft account',
      windowsAuxLoginMicrosoftText: 'Use the local account name as the SSH username (the part after the backslash in whoami); the password is the Microsoft account password, not the Windows Hello PIN.',
      windowsAuxLoginLocalTitle: 'Not signed in with a Microsoft account (local account)',
      windowsAuxLoginLocalText: 'Use this Windows local account’s username and local password for SSH (the username is also the part after the backslash in whoami), not the Windows Hello PIN.',
      windowsAuxLoginKeyTitle: 'Use public-key login instead (recommended for automation)',
      windowsAuxLoginKeyText: 'Add the other machine’s ~/.ssh/id_*.pub line to an authorized keys file on this PC: administrators use C:\\ProgramData\\ssh\\administrators_authorized_keys; standard users use %USERPROFILE%\\.ssh\\authorized_keys. That machine can then log in with its matching private key without a password.',
      windowsAuxLoginNote: 'Type passwords only at the terminal prompt yourself; never put them in scripts, command-line arguments, or chat logs. If the Microsoft account password is rejected, make sure it is not the PIN; passwordless or passkey-only accounts cannot use SSH password login, so use a public key instead.',
      windowsAuxJobDone: 'Installation complete; SSH service is ready',
      windowsAuxJobCancelled: 'Administrator approval was cancelled; nothing changed',
      windowsAuxJobFailed: 'Installation failed',
      windowsAuxPhaseWaitingAdmin: 'Requesting administrator permission (click "Yes" in the UAC prompt)…',
      windowsAuxPhaseDownload: 'Downloading and verifying the OpenSSH package…',
      windowsAuxPhaseInstall: 'Installing OpenSSH to Program Files…',
      windowsAuxPhaseService: 'Registering and starting the sshd service…',
      windowsAuxPhaseFirewall: 'Allowing TCP 22 through the firewall…',
      windowsAuxPhaseKeys: 'Writing authorized keys…',
      windowsAuxPhaseVerify: 'Running self-checks…',
      windowsAuxPhaseDone: 'Done',
      windowsAuxPhaseFailed: 'Failed',
      windowsAuxPhaseUnknown: 'Working…',
    }

    function formatText(template, vars) {
      if (vars === undefined || vars === null) return template
      return template.replace(/\{(\w+)\}/gu, (whole, key) =>
        Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : whole)
    }

    // 拖动排序几何（与 workspace-manager / run-deck 的按钮拖动同一套）：
    // 被拖行跟指针走，其余行按 previewOffsets 带过渡让位，落点只由实测行高、行距和指针位移决定。
    function restTops(heights, gap) {
      const tops = []
      let y = 0
      for (const height of heights) {
        tops.push(y)
        y += height + gap
      }
      return tops
    }

    function moveInOrder(list, from, to) {
      const next = [...list]
      if (from === to || from < 0 || from >= next.length) return next
      const moved = next.splice(from, 1)[0]
      if (moved === undefined) return next
      next.splice(to, 0, moved)
      return next
    }

    function dropIndexFor(heights, gap, from, dy) {
      if (from < 0 || from >= heights.length) return Math.max(0, from)
      const tops = restTops(heights, gap)
      const center = (tops[from] ?? 0) + (heights[from] ?? 0) / 2 + dy
      let to = 0
      for (let index = 0; index < heights.length; index += 1) {
        if (index === from) continue
        if ((tops[index] ?? 0) + (heights[index] ?? 0) / 2 < center) to += 1
      }
      return to
    }

    function previewOffsets(heights, gap, from, to) {
      const tops = restTops(heights, gap)
      const offsets = heights.map(() => 0)
      let y = tops[0] ?? 0
      for (const id of moveInOrder(heights.map((_, index) => index), from, to)) {
        offsets[id] = y - (tops[id] ?? 0)
        y += (heights[id] ?? 0) + gap
      }
      return offsets
    }

    function makeTranslate(t) {
      return (key, vars) => {
        let value
        if (typeof t === 'function') {
          try {
            value = t(key)
          } catch {
            value = undefined
          }
        }
        if (typeof value !== 'string' || value.length === 0 || value === key) {
          value = zh[key] ?? en[key] ?? key
        }
        return formatText(value, vars)
      }
    }

    // ───────────────────────────── API ─────────────────────────────

    async function readJson(response) {
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error(`HTTP ${response.status}`)
      }
      if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
        const error = new Error(payload?.message ?? `HTTP ${response.status}`)
        if (typeof payload?.code === 'string') error.code = payload.code
        throw error
      }
      return payload
    }

    async function apiGet(path) {
      const response = await fetch(`${API_BASE}${path}`, { headers: { accept: 'application/json' } })
      return readJson(response)
    }

    async function apiPost(path, body) {
      const response = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      return readJson(response)
    }

    /** 读取一个凭据引用的当前值（只用于面板弹窗回显，取不到按空值处理）。 */
    async function fetchCredentialValue(rawRef) {
      const ref = typeof rawRef === 'string' ? rawRef.trim() : ''
      if (ref.length === 0) return ''
      try {
        const payload = await apiPost('/credentials/resolve', { ref })
        return typeof payload?.value === 'string' ? payload.value : ''
      } catch {
        return ''
      }
    }

    // ───────────────────────────── data helpers ─────────────────────────────

    function clone(value) {
      return JSON.parse(JSON.stringify(value))
    }

    function emptyMachine() {
      return {
        id: '',
        name: '',
        hostname: '',
        role: '',
        purpose: '',
        os: '',
        arch: '',
        cpu: '',
        memory: '',
        gpu: '',
        performance: '',
        storage: [],
        addresses: [],
        access: [],
        power: '',
        services: [],
        notes: '',
        forbidden: '',
        confirm_before: '',
        maintenance: '',
        tags: [],
        custom: [],
      }
    }

    function emptyService() {
      return {
        id: '',
        name: '',
        kind: '',
        protocol: '',
        port: '',
        endpoint: '',
        description: '',
        usage: '',
        notes: '',
        authMode: '',
        authRef: '',
        custom: [],
      }
    }

    function normalizeServiceDraft(service) {
      const base = emptyService()
      if (service === null || typeof service !== 'object' || Array.isArray(service)) return base
      const draft = { ...base, ...clone(service) }
      if (!Array.isArray(draft.custom)) draft.custom = []
      return draft
    }

    function normalizeDraft(machine) {
      const base = emptyMachine()
      if (machine === null || typeof machine !== 'object') return base
      const draft = { ...base, ...clone(machine) }
      for (const key of ['storage', 'addresses', 'access', 'custom', 'tags']) {
        if (!Array.isArray(draft[key])) draft[key] = []
      }
      draft.access = draft.access.map(normalizeAccessRow)
      draft.services = Array.isArray(draft.services) ? draft.services.map(normalizeServiceDraft) : []
      return draft
    }

    function accessAuthTypeOf(row) {
      const raw = typeof row?.authType === 'string' ? row.authType.trim() : ''
      if (raw === 'password' || raw === 'privateKey' || raw === 'alias') return raw
      if (typeof row?.keyPath === 'string' && row.keyPath.trim().length > 0) return 'privateKey'
      if (typeof row?.authRef === 'string' && row.authRef.trim().length > 0) return 'password'
      if (typeof row?.alias === 'string' && row.alias.trim().length > 0) return 'alias'
      return 'password'
    }

    function normalizeAccessRow(row) {
      const source = row !== null && typeof row === 'object' && !Array.isArray(row) ? row : {}
      return {
        protocol: typeof source.protocol === 'string' ? source.protocol : '',
        port: typeof source.port === 'string' ? source.port : '',
        user: typeof source.user === 'string' ? source.user : '',
        authType: accessAuthTypeOf(source),
        keyPath: typeof source.keyPath === 'string' ? source.keyPath : '',
        alias: typeof source.alias === 'string' ? source.alias : '',
        authRef: typeof source.authRef === 'string' ? source.authRef : '',
      }
    }

    function cleanAccessRowForSave(row) {
      const type = accessAuthTypeOf(row)
      const cleaned = { ...(row !== null && typeof row === 'object' && !Array.isArray(row) ? row : {}), authType: type }
      if (type === 'password') {
        cleaned.keyPath = ''
        cleaned.alias = ''
      } else if (type === 'privateKey') {
        cleaned.authRef = ''
        cleaned.alias = ''
      } else {
        cleaned.authRef = ''
        cleaned.keyPath = ''
      }
      return cleaned
    }

    function chooseMachine(snapshot, preferId) {
      const machines = snapshot?.machines ?? []
      if (preferId !== undefined && preferId !== null) {
        const found = machines.find(machine => machine.id === preferId)
        if (found !== undefined) return found
      }
      if (snapshot?.currentMachineId) {
        const current = machines.find(machine => machine.id === snapshot.currentMachineId)
        if (current !== undefined) return current
      }
      return machines[0] ?? null
    }

    function rowsOf(value, keys) {
      if (!Array.isArray(value)) return []
      const rows = []
      for (const item of value) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
        const row = {}
        let hasContent = false
        for (const key of keys) {
          row[key] = typeof item[key] === 'string' ? item[key].trim() : ''
          if (row[key].length > 0) hasContent = true
        }
        if (hasContent) rows.push(row)
      }
      return rows
    }

    function mergeDetectedFacts(draft, facts) {
      const next = { ...draft }
      const source = facts !== null && typeof facts === 'object' ? facts : {}
      const hostname = typeof source.hostname === 'string' ? source.hostname.trim() : ''
      if (hostname.length > 0) next.hostname = hostname
      for (const key of ['os', 'arch', 'cpu', 'memory', 'gpu']) {
        const value = typeof source[key] === 'string' ? source[key].trim() : ''
        if (value.length > 0) next[key] = value
      }
      if ((next.role === undefined || next.role === '') && typeof source.role === 'string' && source.role.length > 0) {
        next.role = source.role
      }
      const detectedAddresses = rowsOf(source.addresses, ['type', 'value']).filter(row => row.value.length > 0)
      if (detectedAddresses.length > 0) {
        const existing = Array.isArray(next.addresses) ? next.addresses : []
        if (existing.length === 0) {
          next.addresses = detectedAddresses
        } else {
          const seen = new Set(existing.map(row => `${row?.type ?? ''}|${row?.value ?? ''}`))
          const merged = [...existing]
          for (const row of detectedAddresses) {
            const key = `${row.type}|${row.value}`
            if (!seen.has(key)) {
              seen.add(key)
              merged.push(row)
            }
          }
          next.addresses = merged
        }
      }
      const detectedStorage = rowsOf(source.storage, ['mount', 'device', 'model', 'capacity', 'media', 'usage']).filter(row => row.mount.length > 0)
      if (detectedStorage.length > 0) {
        const existing = Array.isArray(next.storage) ? next.storage : []
        if (existing.length === 0) {
          next.storage = detectedStorage
        } else {
          const seen = new Set(existing.map(row => String(row?.mount ?? '').trim().toLowerCase()))
          const merged = [...existing]
          for (const row of detectedStorage) {
            const key = row.mount.trim().toLowerCase()
            if (!seen.has(key)) {
              seen.add(key)
              merged.push(row)
            }
          }
          next.storage = merged
        }
      }
      const detectedCustom = Array.isArray(source.custom) ? source.custom : []
      if (detectedCustom.length > 0) {
        const existing = Array.isArray(next.custom) ? next.custom : []
        const merged = existing.map(row => ({ ...(row ?? {}) }))
        for (const item of detectedCustom) {
          if (item === null || typeof item !== 'object') continue
          const key = typeof item.key === 'string' ? item.key.trim() : ''
          if (key.length === 0) continue
          let text = ''
          if (typeof item.text === 'string') text = item.text
          else if (typeof item.value === 'string') text = item.value
          else if (item.value !== undefined && item.value !== null) {
            try { text = JSON.stringify(item.value, null, 2) } catch { text = '' }
          }
          if (typeof item.error === 'string' && text.length === 0) continue
          const index = merged.findIndex(row => typeof row?.key === 'string' && row.key.toLowerCase() === key.toLowerCase())
          if (index >= 0) merged[index] = { ...merged[index], key: merged[index].key || key, text }
          else merged.push({ key, text })
        }
        next.custom = merged
      }
      return next
    }

    // ───────────────────────────── UI primitives ─────────────────────────────

    function TextInput({ value, onChange, onBlur, placeholder, ariaLabel, disabled, type, autoComplete, invalid }) {
      return h('input', {
        className: `mc-input${invalid === true ? ' mc-input-invalid' : ''}`,
        type: type ?? 'text',
        value: typeof value === 'string' ? value : '',
        placeholder: placeholder ?? '',
        'aria-label': ariaLabel ?? placeholder ?? '',
        disabled: disabled === true,
        ...(autoComplete === undefined ? {} : { autoComplete }),
        onChange: event => onChange(event.target.value),
        ...(typeof onBlur === 'function' ? { onBlur: () => onBlur() } : {}),
      })
    }

    function SecretInput({ value, onChange, placeholder, ariaLabel, disabled, autoComplete, invalid, autoFocus, t }) {
      const [revealed, setRevealed] = React.useState(false)
      const inputRef = React.useRef(null)
      React.useEffect(() => {
        if (autoFocus !== true) return
        const node = inputRef.current
        if (node === null || node === undefined || typeof node.focus !== 'function') return
        node.focus()
        if (typeof node.select === 'function') node.select()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])
      const toggleLabel = revealed === true ? t('secretHide') : t('secretShow')
      return h('div', { className: 'mc-secret-wrap' }, [
        h('input', {
          key: 'input',
          ref: inputRef,
          className: `mc-input${invalid === true ? ' mc-input-invalid' : ''}`,
          type: revealed === true ? 'text' : 'password',
          value: typeof value === 'string' ? value : '',
          placeholder: placeholder ?? '',
          'aria-label': ariaLabel ?? placeholder ?? '',
          disabled: disabled === true,
          ...(autoComplete === undefined ? {} : { autoComplete }),
          ...(autoFocus === true ? { autoFocus: true } : {}),
          onChange: event => onChange(event.target.value),
          onFocus: event => {
            const target = event?.target ?? event?.currentTarget
            if (target !== null && target !== undefined && typeof target.select === 'function') target.select()
          },
        }),
        h('button', {
          key: 'toggle',
          type: 'button',
          className: 'mc-secret-toggle',
          disabled: disabled === true,
          title: toggleLabel,
          'aria-label': toggleLabel,
          'aria-pressed': revealed === true ? 'true' : 'false',
          onClick: () => setRevealed(prev => !prev),
        }, h(ActionIcon, { name: revealed === true ? 'eyeOff' : 'eye' })),
      ])
    }

    function TextArea({ value, onChange, placeholder, ariaLabel, rows, disabled, mono }) {
      return h('textarea', {
        className: `mc-input${mono === true ? ' mc-mono' : ''}`,
        value: typeof value === 'string' ? value : '',
        placeholder: placeholder ?? '',
        'aria-label': ariaLabel ?? placeholder ?? '',
        rows: rows ?? 3,
        disabled: disabled === true,
        onChange: event => onChange(event.target.value),
      })
    }

    function SelectInput({ value, onChange, options, ariaLabel, disabled }) {
      const current = typeof value === 'string' ? value : ''
      const known = options.some(option => option.value === current)
      const list = known ? options : [{ value: current, label: current }, ...options]
      return h('select', {
        className: 'mc-input',
        value: current,
        'aria-label': ariaLabel ?? '',
        disabled: disabled === true,
        onChange: event => onChange(event.target.value),
      }, list.map(option => h('option', { key: option.value, value: option.value }, option.label)))
    }

    function ActionIcon({ name }) {
      const common = {
        className: 'mc-action-icon',
        width: 15,
        height: 15,
        viewBox: '0 0 20 20',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      }
      if (name === 'refresh') {
        return h('svg', common, [
          h('path', { key: 'arc', d: 'M16 10a6 6 0 1 1-1.8-4.2' }),
          h('path', { key: 'head', d: 'M16 4v3.4h-3.4' }),
        ])
      }
      if (name === 'settings') {
        return h('svg', common, [
          h('circle', { key: 'c', cx: 10, cy: 10, r: 2.4 }),
          h('path', { key: 'gear', d: 'M10 3v2.1M10 14.9V17M3 10h2.1M14.9 10H17M5 5l1.5 1.5M13.5 13.5L15 15M15 5l-1.5 1.5M6.5 13.5L5 15' }),
          h('circle', { key: 'outer', cx: 10, cy: 10, r: 5.6 }),
        ])
      }
      if (name === 'save') {
        return h('svg', common, [
          h('path', { key: 'body', d: 'M3.5 4a1 1 0 0 1 1-1h8.6L16.5 6.4V16a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4z' }),
          h('path', { key: 'top', d: 'M7 3v5h5.5V3' }),
          h('path', { key: 'bottom', d: 'M6 12h8v4.5H6z' }),
        ])
      }
      if (name === 'delete') {
        return h('svg', common, [
          h('path', { key: 'lid', d: 'M4 6h12' }),
          h('path', { key: 'handle', d: 'M8 6V4h4v2' }),
          h('path', { key: 'bin', d: 'M6 6l.8 10h6.4L14 6' }),
          h('path', { key: 'line1', d: 'M8.5 9v4.5M11.5 9v4.5' }),
        ])
      }
      if (name === 'export') {
        return h('svg', common, [
          h('path', { key: 'arrow', d: 'M10 12V3M6.5 6.5L10 3l3.5 3.5' }),
          h('path', { key: 'tray', d: 'M4 13.5V16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-2.5' }),
        ])
      }
      if (name === 'import') {
        return h('svg', common, [
          h('path', { key: 'arrow', d: 'M10 3v9M6.5 8.5L10 12l3.5-3.5' }),
          h('path', { key: 'tray', d: 'M4 13.5V16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-2.5' }),
        ])
      }
      if (name === 'add') {
        return h('svg', common, [
          h('path', { key: 'h', d: 'M4.5 10h11' }),
          h('path', { key: 'v', d: 'M10 4.5v11' }),
        ])
      }
      if (name === 'cancel') {
        return h('svg', common, [
          h('path', { key: 'l1', d: 'M5.5 5.5l9 9' }),
          h('path', { key: 'l2', d: 'M14.5 5.5l-9 9' }),
        ])
      }
      if (name === 'landrop') {
        return h('svg', common, [
          h('circle', { key: 'center', cx: 10, cy: 10, r: 2 }),
          h('path', { key: 'l1', d: 'M10 10L4.5 5.8M10 10l5.5-4.2M10 10l-5 5' }),
          h('circle', { key: 'd1', cx: 4.5, cy: 5.8, r: 1.2, fill: 'currentColor', stroke: 'none' }),
          h('circle', { key: 'd2', cx: 15.5, cy: 5.8, r: 1.2, fill: 'currentColor', stroke: 'none' }),
          h('circle', { key: 'd3', cx: 5, cy: 15, r: 1.2, fill: 'currentColor', stroke: 'none' }),
        ])
      }
      if (name === 'receive') {
        return h('svg', common, [
          h('path', { key: 'arrow', d: 'M10 3v9M6.5 8.5L10 12l3.5-3.5' }),
          h('path', { key: 'tray', d: 'M4 13.5V16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-2.5' }),
        ])
      }
      if (name === 'grip') {
        return h('svg', common, [
          h('path', { key: 'l1', d: 'M4 5h12' }),
          h('path', { key: 'l2', d: 'M4 10h12' }),
          h('path', { key: 'l3', d: 'M4 15h12' }),
        ])
      }
      if (name === 'eye') {
        return h('svg', common, [
          h('path', { key: 'outline', d: 'M2.5 10s2.7-4.5 7.5-4.5 7.5 4.5 7.5 4.5-2.7 4.5-7.5 4.5S2.5 10 2.5 10z' }),
          h('circle', { key: 'pupil', cx: 10, cy: 10, r: 2.2 }),
        ])
      }
      if (name === 'eyeOff') {
        return h('svg', common, [
          h('path', { key: 'outline', d: 'M2.5 10s2.7-4.5 7.5-4.5 7.5 4.5 7.5 4.5-2.7 4.5-7.5 4.5S2.5 10 2.5 10z' }),
          h('circle', { key: 'pupil', cx: 10, cy: 10, r: 2.2 }),
          h('path', { key: 'slash', d: 'M3.5 3.5l13 13' }),
        ])
      }
      return null
    }

    function WindowsLogoIcon({ size = 14 }) {
      return h('svg', {
        className: 'mc-windows-logo',
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'currentColor',
        'aria-hidden': true,
      }, [
        h('path', { key: 'tl', d: 'M3 5.1 10.4 4.1V11.4H3Z' }),
        h('path', { key: 'tr', d: 'M11.6 3.9 21 2.6V11.4H11.6Z' }),
        h('path', { key: 'bl', d: 'M3 12.6H10.4V19.9L3 18.9Z' }),
        h('path', { key: 'br', d: 'M11.6 12.6H21V21.4L11.6 20.1Z' }),
      ])
    }

    function ToggleSwitch({ checked, disabled, onChange, label, ariaLabel }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked === true ? 'true' : 'false',
        'aria-label': ariaLabel ?? label ?? '',
        className: `mc-switch${checked === true ? ' on' : ''}`,
        disabled: disabled === true,
        onClick: () => {
          if (disabled === true) return
          if (typeof onChange === 'function') onChange(checked !== true)
        },
      }, [
        h('span', { key: 'track', className: 'mc-switch-track', 'aria-hidden': true }, [
          h('span', { key: 'thumb', className: 'mc-switch-thumb' }),
        ]),
        label === undefined || label === null || label === '' ? null : h('span', { key: 'label', className: 'mc-switch-label', children: label }),
      ])
    }

    function Field({ label, hint, wide, children, right }) {
      return h('div', { className: `mc-field${wide === true ? ' wide' : ''}` }, [
        h('div', { key: 'label-row', className: 'mc-field-label' }, [
          h('label', { key: 'label', children: label }),
          right === undefined || right === null ? null : h('span', { key: 'right', className: 'mc-field-right', children: right }),
        ]),
        children,
        hint === undefined || hint === null || hint === ''
          ? null
          : h('div', { key: 'hint', className: 'mc-hint', children: hint }),
      ])
    }

    function makeOptions(t, pairs) {
      return [
        { value: '', label: t('optionNone') },
        ...pairs.map(([value, labelKey]) => ({ value, label: t(labelKey) })),
      ]
    }

    const ROLE_PRESETS = ['local', 'laptop', 'workstation', 'server', 'nas', 'router']
    const ROLE_OPTIONS = [['local', 'roleLocal'], ['laptop', 'roleLaptop'], ['workstation', 'roleWorkstation'], ['server', 'roleServer'], ['nas', 'roleNas'], ['router', 'roleRouter'], ['other', 'roleOther']]
    const PERF_OPTIONS = [['main', 'perfMain'], ['normal', 'perfNormal'], ['weak', 'perfWeak']]
    const MEDIA_OPTIONS = [['nvme', 'mediaNvme'], ['ssd', 'mediaSsd'], ['hdd', 'mediaHdd'], ['smr', 'mediaSmr'], ['network', 'mediaNetwork'], ['other', 'mediaOther']]
    const ADDR_TYPE_OPTIONS = [['lan', 'addrLan'], ['vpn', 'addrVpn'], ['public', 'addrPublic'], ['domain', 'addrDomain'], ['other', 'addrOther']]
    const PROTOCOL_OPTIONS = [['ssh', 'protoSsh'], ['smb', 'protoSmb'], ['rdp', 'protoRdp'], ['http', 'protoHttp'], ['webdav', 'protoWebdav'], ['other', 'protoOther']]
    const PROMPT_MODE_TABS = [
      ['local-init', 'promptModeLocalInit'],
      ['local-update', 'promptModeLocalUpdate'],
      ['remote-init', 'promptModeRemoteInit'],
      ['remote-update', 'promptModeRemoteUpdate'],
    ]
    const PROMPT_SEGMENT_LABELS = {
      common: 'segCommon',
      sourceLocal: 'segSourceLocal',
      sourceRemote: 'segSourceRemote',
      credentialLocal: 'segCredentialLocal',
      credentialRemote: 'segCredentialRemote',
      initWorkflow: 'segInitWorkflow',
      updateWorkflow: 'segUpdateWorkflow',
      remoteRuntime: 'segRemoteRuntime',
    }
    const PROMPT_SCOPE_LABELS = {
      all: 'scopeAll',
      action: 'scopeAction',
      source: 'scopeSource',
      runtime: 'scopeRuntime',
    }

    function ListEditor({ rows, columns, onChange, t, addLabel, gridTemplateColumns, minWidth }) {
      const list = Array.isArray(rows) ? rows : []
      const update = (index, key, value) => {
        onChange(list.map((row, at) => at === index ? { ...(row ?? {}), [key]: value } : row))
      }
      const patch = (index, values) => {
        onChange(list.map((row, at) => at === index ? { ...(row ?? {}), ...values } : row))
      }
      const remove = index => onChange(list.filter((_, at) => at !== index))
      const add = () => {
        const row = {}
        for (const column of columns) row[column.key] = column.defaultValue ?? ''
        onChange([...list, row])
      }
      return h('div', { className: 'mc-list-editor' }, [
        h('div', { key: 'scroll', className: 'mc-list-scroll' }, [
          h('div', { key: 'inner', className: 'mc-list-rows', style: { minWidth: minWidth ?? 'auto' } }, [
            list.length === 0
              ? h('div', { key: 'empty', className: 'mc-empty-row', children: t('listEmpty') })
              : h('div', { key: 'header', className: 'mc-list-header', style: { gridTemplateColumns } }, [
                  ...columns.map(column => h('span', { key: column.key }, column.label)),
                  h('span', { key: 'remove' }),
                ]),
            ...list.map((row, index) => h('div', {
              key: index,
              className: 'mc-list-row',
              style: { gridTemplateColumns },
            }, [
              ...columns.map(column => column.renderCell !== undefined
                ? h('div', { key: column.key, className: 'mc-cell' }, column.renderCell(row, value => update(index, column.key, value), values => patch(index, values), index))
                : column.options !== undefined
                ? h(SelectInput, {
                    key: column.key,
                    value: row?.[column.key] ?? '',
                    options: column.options,
                    ariaLabel: column.label,
                    onChange: value => update(index, column.key, value),
                  })
                : h(TextInput, {
                    key: column.key,
                    value: row?.[column.key] ?? '',
                    placeholder: column.placeholder ?? column.label,
                    ariaLabel: column.label,
                    invalid: typeof column.invalid === 'function' ? column.invalid(row) === true : false,
                    onChange: value => update(index, column.key, value),
                  })),
              h('button', {
                key: 'remove',
                type: 'button',
                className: 'mc-btn danger',
                title: t('removeRow'),
                'aria-label': t('removeRow'),
                onClick: () => remove(index),
                children: '×',
              }),
            ])),
          ]),
        ]),
        h('button', { key: 'add', type: 'button', className: 'mc-add-row', onClick: add, children: `+ ${addLabel}` }),
      ])
    }

    function CredentialRefInput({ value, onChange, placeholder, ariaLabel, invalid, disabled, actionLabel, onAction }) {
      const ref = typeof value === 'string' ? value.trim() : ''
      return h('div', { className: 'mc-input-action-wrap' }, [
        h(TextInput, {
          key: 'input',
          value,
          placeholder,
          ariaLabel,
          invalid,
          disabled,
          onChange,
        }),
        ref.length > 0
          ? h('button', {
              key: 'action',
              type: 'button',
              className: 'mc-input-inline-btn',
              disabled: disabled === true,
              onClick: () => onAction(),
              children: actionLabel,
            })
          : null,
      ])
    }

    function KeyPickerModal(props) {
      const { t, target, busy, error, onChoose, onBrowse, onCancel } = props
      const keys = Array.isArray(target?.keys) ? target.keys : []
      const keyOptions = keys.map(key => {
        const path = key.path ?? `~/.ssh/${key.name}`
        return { value: path, label: `${path}${key.encrypted === true ? t('remoteKeyEncryptedSuffix') : ''}` }
      })
      const [customPath, setCustomPath] = React.useState(target?.current ?? '')
      const [selectedKey, setSelectedKey] = React.useState(() => {
        const current = target?.current ?? ''
        if (keyOptions.some(option => option.value === current)) return current
        return keyOptions[0]?.value ?? ''
      })
      React.useEffect(() => { setCustomPath(target?.current ?? '') }, [target?.current])
      React.useEffect(() => {
        setSelectedKey(prev => {
          if (prev.length > 0 && keyOptions.some(option => option.value === prev)) return prev
          const current = target?.current ?? ''
          if (current.length > 0 && keyOptions.some(option => option.value === current)) return current
          return keyOptions[0]?.value ?? ''
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [target?.keys, target?.current])
      const trimmed = customPath.trim()
      return h('div', { className: 'mc-modal-overlay' }, [
        h('div', { key: 'dialog', className: 'mc-modal mc-key-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('keyPickTitle') }, [
          h('div', { key: 'head', className: 'mc-modal-head' }, [
            h('h3', { key: 'title', children: t('keyPickTitle') }),
          ]),
          h('div', { key: 'body', className: 'mc-modal-body' }, [
            h('div', { key: 'hint', className: 'mc-hint', children: t('fieldKeyPathHint') }),
            h('div', { key: 'local-label', className: 'mc-import-label', children: t('keyPickLocalList') }),
            keyOptions.length === 0
              ? h('div', { key: 'empty', className: 'mc-hint', children: t('keyPickEmpty') })
              : h('div', { key: 'key-row', className: 'mc-key-custom' }, [
                  h(SelectInput, {
                    key: 'local-select',
                    value: selectedKey,
                    options: keyOptions,
                    ariaLabel: t('keyPickLocalList'),
                    disabled: busy === true,
                    onChange: setSelectedKey,
                  }),
                  h('button', {
                    key: 'use',
                    type: 'button',
                    className: 'mc-btn primary',
                    disabled: busy === true || selectedKey.length === 0,
                    onClick: () => onChoose(selectedKey),
                    children: t('keyPickUse'),
                  }),
                ]),
            h('div', { key: 'custom-label', className: 'mc-import-label', children: t('keyPickCustom') }),
            h('div', { key: 'custom-row', className: 'mc-key-custom' }, [
              h(TextInput, {
                key: 'custom-input',
                value: customPath,
                placeholder: t('keyPickCustomPh'),
                ariaLabel: t('keyPickCustom'),
                disabled: busy === true,
                onChange: value => setCustomPath(value),
              }),
              h('button', {
                key: 'browse',
                type: 'button',
                className: 'mc-btn',
                disabled: busy === true,
                onClick: () => onBrowse(),
                children: busy === true ? t('keyPickBrowsing') : t('keyPickBrowse'),
              }),
              h('button', {
                key: 'confirm',
                type: 'button',
                className: 'mc-btn primary',
                disabled: busy === true || trimmed.length === 0,
                onClick: () => onChoose(trimmed),
                children: t('keyPickConfirm'),
              }),
            ]),
            error !== null && error !== undefined && error !== ''
              ? h('div', { key: 'error', className: 'mc-status error', role: 'alert', children: error })
              : null,
          ]),
          h('div', { key: 'foot', className: 'mc-modal-foot' }, [
            h('button', {
              key: 'cancel',
              type: 'button',
              className: 'mc-btn',
              disabled: busy === true,
              onClick: onCancel,
              children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('cancel') })],
            }),
          ]),
        ]),
      ])
    }

    function CredentialEditModal(props) {
      const {
        ref, t, configured, info, credentialsAvailable, secret, busy, confirmClear, error,
        onChangeSecret, onSave, onCancel, onRequestClear, onConfirmClear, onCancelClear,
      } = props
      const unavailable = credentialsAvailable === false
      const title = configured ? t('credentialUpdate') : t('credentialSet')
      return h('div', { className: 'mc-modal-overlay' }, [
        h('div', { key: 'dialog', className: 'mc-modal mc-credential-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, [
          h('div', { key: 'head', className: 'mc-modal-head' }, [
            h('h3', { key: 'title', children: title }),
          ]),
          h('div', { key: 'body', className: 'mc-modal-body' }, [
            h('div', { key: 'ref-line', className: 'mc-credential-modal-ref' }, [
              h('span', { key: 'label', children: `${t('fieldAuthRef')}：` }),
              h('code', { key: 'ref', children: ref }),
            ]),
            unavailable
              ? h('div', { key: 'unavailable', className: 'mc-status warn', children: t('credentialUnavailable') })
              : null,
            h(SecretInput, {
              key: 'secret',
              t,
              autoFocus: true,
              value: secret,
              placeholder: t('credentialValuePh'),
              ariaLabel: t('credentialValuePh'),
              disabled: busy === true || unavailable,
              autoComplete: 'new-password',
              onChange: onChangeSecret,
            }),
            error !== null && error !== undefined && error !== ''
              ? h('div', { key: 'error', className: 'mc-status error', role: 'alert', children: error })
              : null,
            configured && info?.source === 'file'
              ? h('div', { key: 'clear-line', className: 'mc-credential-modal-clear' }, confirmClear === true
                  ? [
                      h('button', { key: 'confirm', type: 'button', className: 'mc-link-btn danger', disabled: busy === true, onClick: onConfirmClear, children: t('credentialConfirmClear', { ref }) }),
                      h('button', { key: 'cancel', type: 'button', className: 'mc-link-btn', disabled: busy === true, onClick: onCancelClear, children: t('cancel') }),
                    ]
                  : [
                      h('button', { key: 'clear', type: 'button', className: 'mc-link-btn danger', disabled: busy === true, onClick: onRequestClear, children: t('credentialClear') }),
                    ])
              : null,
          ]),
          h('div', { key: 'foot', className: 'mc-modal-foot' }, [
            h('button', { key: 'cancel', type: 'button', className: 'mc-btn', disabled: busy === true, onClick: onCancel, children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('cancel') })] }),
            h('button', {
              key: 'save',
              type: 'button',
              className: 'mc-btn primary',
              disabled: busy === true || unavailable || secret.trim().length === 0,
              onClick: onSave,
              children: [h(ActionIcon, { key: 'icon', name: 'save' }), h('span', { key: 'label', children: t('save') })],
            }),
          ]),
        ]),
      ])
    }

    function CustomFields({ rows, onChange, t }) {
      const list = Array.isArray(rows) ? rows : []
      const update = (index, patch) => {
        onChange(list.map((row, at) => at === index ? { ...(row ?? {}), ...patch } : row))
      }
      const remove = index => onChange(list.filter((_, at) => at !== index))
      return h('div', { className: 'mc-custom' }, [
        ...list.map((row, index) => h('div', { key: index, className: 'mc-custom-row' }, [
          h('div', { key: 'head', className: 'mc-custom-head' }, [
            h(TextInput, {
              key: 'key',
              value: row?.key ?? '',
              placeholder: t('fieldCustomKey'),
              ariaLabel: t('fieldCustomKey'),
              onChange: value => update(index, { key: value }),
            }),
            h('button', {
              key: 'remove',
              type: 'button',
              className: 'mc-btn danger',
              onClick: () => remove(index),
              children: t('removeRow'),
            }),
          ]),
          h(TextArea, {
            key: 'text',
            value: row?.text ?? '',
            rows: 3,
            placeholder: t('fieldCustomText'),
            ariaLabel: t('fieldCustomText'),
            onChange: value => update(index, { text: value }),
          }),
        ])),
        h('button', {
          key: 'add',
          type: 'button',
          className: 'mc-btn',
          onClick: () => onChange([...list, { key: '', text: '' }]),
          children: `+ ${t('addCustom')}`,
        }),
      ])
    }

    // ───────────────────────────── editor ─────────────────────────────

    function MachineEditor(props) {
      const {
        draft, tagsText, t, state, busy, isNew, confirmDelete,
        onChangeField, onChangeTags, onChangeCustom,
        onSave, onDelete, onRequestDelete, onCancelDelete, onCancelNew, onFillCurrent,
        credentialTarget, credentialSecret, credentialBusy, credentialConfirm,
        onStartCredential, onCancelCredential, onChangeCredentialSecret, onSaveCredential,
        onRequestClearCredential, onConfirmClearCredential, onCancelClearCredential,
        onOpenService, onAddService,
        onPickKeyPath,
        onCheckKeyPath,
        onInitLocal, onUpdateLocal, onInitRemote, onUpdateRemote, starting, localActionsDisabled, updateDisabled, updateTitle, remoteUpdateDisabled,
      } = props
      const uiBusy = busy === true || credentialBusy === true

      const roleOptions = makeOptions(t, ROLE_OPTIONS)
      const perfOptions = makeOptions(t, PERF_OPTIONS)
      const mediaOptions = makeOptions(t, MEDIA_OPTIONS)
      const addrTypeOptions = makeOptions(t, ADDR_TYPE_OPTIONS)
      const protocolOptions = makeOptions(t, PROTOCOL_OPTIONS)
      const isCustomRole = draft.role !== '' && !ROLE_PRESETS.includes(draft.role) && draft.role !== 'other'
      const roleSelectValue = isCustomRole ? 'other' : draft.role

      const headerActions = [
        h('button', {
          key: 'save',
          type: 'button',
          className: 'mc-btn primary',
          disabled: uiBusy,
          onClick: onSave,
          children: [h(ActionIcon, { key: 'icon', name: 'save' }), h('span', { key: 'label', children: t('save') })],
        }),
      ]
      if (isNew === true) {
        headerActions.push(h('button', {
          key: 'cancel',
          type: 'button',
          className: 'mc-btn',
          disabled: uiBusy,
          onClick: onCancelNew,
          children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('cancel') })],
        }))
      } else if (confirmDelete === true) {
        headerActions.push(h('button', {
          key: 'confirm-delete',
          type: 'button',
          className: 'mc-btn danger',
          disabled: uiBusy,
          onClick: onDelete,
          children: t('confirmDelete', { name: draft.name || t('noName') }),
        }))
        headerActions.push(h('button', {
          key: 'cancel-delete',
          type: 'button',
          className: 'mc-btn',
          disabled: uiBusy,
          onClick: onCancelDelete,
          children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('cancel') })],
        }))
      } else {
        headerActions.push(h('button', {
          key: 'delete',
          type: 'button',
          className: 'mc-btn danger',
          disabled: uiBusy,
          onClick: onRequestDelete,
          children: [h(ActionIcon, { key: 'icon', name: 'delete' }), h('span', { key: 'label', children: t('delete') })],
        }))
      }

      return h('div', { className: 'mc-editor' }, [
        h('div', { key: 'head', className: 'mc-editor-head mc-editor-head-stacked' }, [
          h('div', { key: 'title-row', className: 'mc-editor-title-row' }, [
            h('div', { key: 'title', className: 'mc-editor-title', children: isNew === true ? t('add') : (draft.name || t('noName')) }),
          ]),
          h('div', { key: 'button-row', className: 'mc-editor-button-row' }, [
            h('div', { key: 'local-actions', className: 'mc-actions' }, [
              h('button', {
                key: 'init-local',
                type: 'button',
                className: 'mc-btn primary',
                disabled: uiBusy || localActionsDisabled === true,
                onClick: onInitLocal,
                children: starting === 'init' ? t('initLocalBusy') : t('initLocal'),
              }),
              h('button', {
                key: 'update-local',
                type: 'button',
                className: 'mc-btn',
                disabled: uiBusy || updateDisabled === true,
                title: updateTitle,
                onClick: onUpdateLocal,
                children: starting === 'update' ? t('updateLocalBusy') : t('updateLocal'),
              }),
              h('button', {
                key: 'init-remote',
                type: 'button',
                className: 'mc-btn',
                disabled: uiBusy || localActionsDisabled === true,
                onClick: onInitRemote,
                children: starting === 'remote-init' ? t('initRemoteBusy') : t('initRemote'),
              }),
              h('button', {
                key: 'update-remote',
                type: 'button',
                className: 'mc-btn',
                disabled: uiBusy || updateDisabled === true || remoteUpdateDisabled === true,
                onClick: onUpdateRemote,
                children: starting === 'remote-update' ? t('updateRemoteBusy') : t('updateRemote'),
              }),
            ]),
            h('div', { key: 'actions', className: 'mc-actions mc-editor-actions' }, headerActions),
          ]),
        ]),

        h('div', { key: 'basic', className: 'mc-section' }, [
          h('h3', { key: 'h', children: t('sectionBasic') }),
          h('div', { key: 'grid', className: 'mc-grid' }, [
            h(Field, { key: 'name', label: t('fieldName') },
              h(TextInput, { value: draft.name, placeholder: t('fieldNamePh'), ariaLabel: t('fieldName'), onChange: value => onChangeField('name', value) })),
            h(Field, {
              key: 'hostname',
              label: t('fieldHostname'),
              hint: t('fieldHostnameHint'),
              right: h('button', {
                type: 'button',
                className: 'mc-link-btn',
                disabled: uiBusy,
                onClick: onFillCurrent,
                children: t('fillCurrent'),
              }),
            }, h(TextInput, {
              value: draft.hostname,
              placeholder: state?.currentHostname ?? 'hostname',
              ariaLabel: t('fieldHostname'),
              onChange: value => onChangeField('hostname', value),
            })),
            h(Field, { key: 'role', label: t('fieldRole') }, [
              h(SelectInput, {
                key: 'select',
                value: roleSelectValue,
                options: roleOptions,
                ariaLabel: t('fieldRole'),
                onChange: value => onChangeField('role', value),
              }),
              roleSelectValue === 'other'
                ? h(TextInput, {
                    key: 'custom',
                    value: isCustomRole ? draft.role : '',
                    placeholder: t('fieldRoleCustomPh'),
                    ariaLabel: t('fieldRoleCustom'),
                    onChange: value => onChangeField('role', value),
                  })
                : null,
            ]),
            h(Field, { key: 'purpose', label: t('fieldPurpose') },
              h(TextInput, { value: draft.purpose, placeholder: t('fieldPurposePh'), ariaLabel: t('fieldPurpose'), onChange: value => onChangeField('purpose', value) })),
            h(Field, { key: 'os', label: t('fieldOs') },
              h(TextInput, { value: draft.os, placeholder: 'Windows 11 / Ubuntu 24.04', ariaLabel: t('fieldOs'), onChange: value => onChangeField('os', value) })),
            h(Field, { key: 'arch', label: t('fieldArch') },
              h(TextInput, { value: draft.arch, placeholder: t('fieldArchPh'), ariaLabel: t('fieldArch'), onChange: value => onChangeField('arch', value) })),
          ]),
        ]),

        h('div', { key: 'hardware', className: 'mc-section' }, [
          h('h3', { key: 'h', children: t('sectionHardware') }),
          h('div', { key: 'grid', className: 'mc-grid' }, [
            h(Field, { key: 'cpu', label: t('fieldCpu') },
              h(TextInput, { value: draft.cpu, placeholder: t('fieldCpu'), ariaLabel: t('fieldCpu'), onChange: value => onChangeField('cpu', value) })),
            h(Field, { key: 'memory', label: t('fieldMemory') },
              h(TextInput, { value: draft.memory, placeholder: t('fieldMemory'), ariaLabel: t('fieldMemory'), onChange: value => onChangeField('memory', value) })),
            h(Field, { key: 'gpu', label: t('fieldGpu') },
              h(TextInput, { value: draft.gpu, placeholder: t('fieldGpu'), ariaLabel: t('fieldGpu'), onChange: value => onChangeField('gpu', value) })),
            h(Field, { key: 'performance', label: t('fieldPerformance') },
              h(SelectInput, { value: draft.performance, options: perfOptions, ariaLabel: t('fieldPerformance'), onChange: value => onChangeField('performance', value) })),
          ]),
        ]),

        h('div', { key: 'storage', className: 'mc-section' }, [
          h('h3', { key: 'h', children: t('sectionStorage') }),
          h(ListEditor, {
            key: 'list',
            rows: draft.storage,
            onChange: rows => onChangeField('storage', rows),
            t,
            addLabel: t('addRow'),
            gridTemplateColumns: 'minmax(80px, .9fr) minmax(80px, .9fr) minmax(110px, 1.2fr) minmax(70px, .7fr) minmax(90px, .9fr) minmax(120px, 1.4fr) 30px',
            minWidth: '760px',
            columns: [
              { key: 'mount', label: t('fieldMount'), placeholder: t('fieldMount') },
              { key: 'device', label: t('fieldStorageDevice'), placeholder: t('fieldStorageDevice') },
              { key: 'model', label: t('fieldStorageModel'), placeholder: t('fieldStorageModel') },
              { key: 'capacity', label: t('fieldCapacity'), placeholder: t('fieldCapacity') },
              { key: 'media', label: t('fieldMedia'), options: mediaOptions },
              { key: 'usage', label: t('fieldUsage'), placeholder: t('fieldUsage') },
            ],
          }),
        ]),

        h('div', { key: 'network', className: 'mc-section' }, [
          h('h3', { key: 'h', children: t('sectionNetwork') }),
          h('div', { key: 'grid', className: 'mc-grid' }, [
            h(Field, { key: 'addresses', label: t('fieldAddresses'), wide: true },
              h(ListEditor, {
                rows: draft.addresses,
                onChange: rows => onChangeField('addresses', rows),
                t,
                addLabel: t('addRow'),
                gridTemplateColumns: 'minmax(90px, .7fr) minmax(150px, 1.5fr) 30px',
                minWidth: '280px',
                columns: [
                  { key: 'type', label: t('fieldAddrType'), options: addrTypeOptions },
                  { key: 'value', label: t('fieldAddrValue'), placeholder: t('fieldAddrValuePh') },
                ],
              })),
            h(Field, {
              key: 'access',
              label: t('fieldAccess'),
              hint: h('span', { key: 'auth-hint' }, [
                t('fieldAuthHint'),
                ' ',
                h('span', { key: 'warn', className: 'mc-auth-warning', children: t('fieldAuthWarning') }),
              ]),
              wide: true,
            }, [
              h(ListEditor, {
                key: 'list',
                rows: draft.access,
                onChange: rows => onChangeField('access', rows),
                t,
                addLabel: t('addRow'),
                gridTemplateColumns: 'minmax(70px, .6fr) 56px minmax(70px, .7fr) minmax(120px, .9fr) minmax(180px, 1.6fr) 30px',
                minWidth: '620px',
                columns: [
                  { key: 'protocol', label: t('fieldProtocol'), options: protocolOptions },
                  { key: 'port', label: t('fieldPort'), placeholder: t('fieldPort') },
                  { key: 'user', label: t('fieldUser'), placeholder: t('fieldUser') },
                  {
                    key: 'authType',
                    label: t('fieldAuthType'),
                    defaultValue: 'password',
                    renderCell: (row, setValue, patch) => {
                      const type = accessAuthTypeOf(row)
                      return h(SelectInput, {
                        value: type,
                        options: [
                          { value: 'password', label: t('accessAuthPassword') },
                          { value: 'privateKey', label: t('accessAuthPrivateKey') },
                          { value: 'alias', label: t('accessAuthAlias') },
                        ],
                        ariaLabel: t('fieldAuthType'),
                        disabled: uiBusy,
                        onChange: value => patch({ authType: value }),
                      })
                    },
                  },
                  {
                    key: 'credential',
                    label: t('fieldCredential'),
                    renderCell: (row, setValue, patch, rowIndex) => {
                      const type = accessAuthTypeOf(row)
                      if (type === 'privateKey') {
                        const keyPath = typeof row?.keyPath === 'string' ? row.keyPath.trim() : ''
                        const info = keyPath.length > 0 ? state?.keyStatus?.[keyPath] : undefined
                        const invalid = keyPath.length > 0 && info !== undefined && info.ok !== true
                        return h('div', { className: 'mc-input-action-wrap' }, [
                          h(TextInput, {
                            key: 'input',
                            value: row?.keyPath ?? '',
                            placeholder: t('fieldKeyPathPh'),
                            ariaLabel: t('fieldKeyPath'),
                            invalid,
                            disabled: uiBusy,
                            onChange: value => patch({ keyPath: value }),
                            onBlur: () => {
                              if (typeof onCheckKeyPath === 'function') onCheckKeyPath(row?.keyPath ?? '')
                            },
                          }),
                          h('button', {
                            key: 'action',
                            type: 'button',
                            className: 'mc-input-inline-btn',
                            disabled: uiBusy,
                            onClick: () => {
                              if (typeof onPickKeyPath === 'function') onPickKeyPath(rowIndex)
                            },
                            children: keyPath.length > 0 && info?.ok === true ? t('credentialUpdateShort') : t('credentialSetShort'),
                          }),
                        ])
                      }
                      if (type === 'alias') {
                        return h(TextInput, {
                          value: row?.alias ?? '',
                          placeholder: t('fieldAlias'),
                          ariaLabel: t('fieldAlias'),
                          disabled: uiBusy,
                          onChange: value => patch({ alias: value }),
                        })
                      }
                      const ref = typeof row?.authRef === 'string' ? row.authRef.trim() : ''
                      const configured = ref.length > 0 && state?.authStatus?.[ref]?.configured === true
                      return h(CredentialRefInput, {
                        value: row?.authRef ?? '',
                        placeholder: t('fieldAuthRef'),
                        ariaLabel: t('fieldAuthRef'),
                        invalid: ref.length > 0 && !configured,
                        disabled: uiBusy,
                        actionLabel: configured ? t('credentialUpdateShort') : t('credentialSetShort'),
                        onAction: () => onStartCredential(ref),
                        onChange: value => patch({ authRef: value }),
                      })
                    },
                  },
                ],
              }),
            ]),
            h(Field, { key: 'power', label: t('fieldPower') },
              h(TextInput, { value: draft.power, placeholder: t('fieldPowerPh'), ariaLabel: t('fieldPower'), onChange: value => onChangeField('power', value) })),
          ]),
        ]),

        h('div', { key: 'services', className: 'mc-section' }, [
          h('h3', { key: 'h', children: t('sectionServices') }),
          Array.isArray(draft.services) && draft.services.length > 0
            ? h('div', { key: 'links', className: 'mc-service-links' }, draft.services.map((service, index) => h('button', {
                key: service.id || service.name || index,
                type: 'button',
                className: 'mc-link-btn mc-service-link',
                disabled: uiBusy,
                onClick: () => onOpenService(service),
                children: service.name || t('serviceDetailTitle'),
              })))
            : h('div', { key: 'empty', className: 'mc-hint', children: t('serviceEmpty') }),
          h('div', { key: 'actions', className: 'mc-actions' }, [
            h('button', {
              key: 'add-service',
              type: 'button',
              className: 'mc-btn accent',
              disabled: uiBusy,
              onClick: onAddService,
              children: `+ ${t('serviceAdd')}`,
            }),
          ]),
        ]),

        h('div', { key: 'rules', className: 'mc-section' }, [
          h('h3', { key: 'h', children: t('sectionRules') }),
          h('div', { key: 'grid', className: 'mc-grid' }, [
            h(Field, { key: 'notes', label: t('fieldNotes'), wide: true },
              h(TextArea, { value: draft.notes, rows: 3, ariaLabel: t('fieldNotes'), onChange: value => onChangeField('notes', value) })),
            h(Field, { key: 'forbidden', label: t('fieldForbidden'), wide: true },
              h(TextArea, { value: draft.forbidden, rows: 3, ariaLabel: t('fieldForbidden'), onChange: value => onChangeField('forbidden', value) })),
            h(Field, { key: 'confirm_before', label: t('fieldConfirm'), wide: true },
              h(TextArea, { value: draft.confirm_before, rows: 3, ariaLabel: t('fieldConfirm'), onChange: value => onChangeField('confirm_before', value) })),
            h(Field, { key: 'maintenance', label: t('fieldMaintenance'), wide: true },
              h(TextArea, { value: draft.maintenance, rows: 3, ariaLabel: t('fieldMaintenance'), onChange: value => onChangeField('maintenance', value) })),
          ]),
        ]),

        h('div', { key: 'custom', className: 'mc-section' }, [
          h('h3', { key: 'h', children: t('sectionCustom') }),
          h('div', { key: 'grid', className: 'mc-grid' }, [
            h(Field, { key: 'tags', label: t('fieldTags'), wide: true },
              h(TextInput, {
                value: tagsText,
                placeholder: t('fieldTagsPh'),
                ariaLabel: t('fieldTags'),
                onChange: onChangeTags,
              })),
            h(Field, { key: 'custom-fields', label: t('fieldCustom'), wide: true },
              h(CustomFields, { rows: draft.custom, onChange: onChangeCustom, t })),
          ]),
        ]),

        h('div', { key: 'bottom-actions', className: 'mc-actions mc-bottom-actions' }, [
          h('button', {
            key: 'save-bottom',
            type: 'button',
            className: 'mc-btn primary',
            disabled: uiBusy,
            onClick: onSave,
            children: [h(ActionIcon, { key: 'icon', name: 'save' }), h('span', { key: 'label', children: t('save') })],
          }),
        ]),
      ])
    }

    function ServiceEditor(props) {
      const {
        service, machine, t, state, busy, isNew, confirmDelete,
        onChange, onChangeCustom, onSave, onDelete, onRequestDelete, onCancelDelete,
        onBack, credentialTarget, credentialSecret, credentialBusy, credentialConfirm,
        onStartCredential, onCancelCredential, onChangeCredentialSecret, onSaveCredential,
        onRequestClearCredential, onConfirmClearCredential, onCancelClearCredential,
      } = props
      const uiBusy = busy === true || credentialBusy === true
      const authModeValue = typeof service.authMode === 'string' ? service.authMode : ''
      const ownAuthRef = authModeValue === 'own' && typeof service.authRef === 'string' ? service.authRef.trim() : ''
      const authModeOptions = [
        { value: '', label: t('serviceAuthModeNone') },
        { value: 'inherit', label: t('serviceAuthModeInherit') },
        { value: 'own', label: t('serviceAuthModeOwn') },
      ]
      const machineAccessRefs = (Array.isArray(machine?.access) ? machine.access : [])
        .map(row => typeof row?.authRef === 'string' ? row.authRef.trim() : '')
        .filter(ref => ref.length > 0)
      const inheritHint = machineAccessRefs.length > 0
        ? t('fieldServiceInheritHint', { refs: machineAccessRefs.join('、') })
        : t('fieldServiceInheritEmpty')

      const headerActions = [
        h('button', {
          key: 'save',
          type: 'button',
          className: 'mc-btn primary',
          disabled: uiBusy,
          onClick: onSave,
          children: [h(ActionIcon, { key: 'icon', name: 'save' }), h('span', { key: 'label', children: t('save') })],
        }),
      ]
      if (isNew !== true) {
        if (confirmDelete === true) {
          headerActions.push(h('button', {
            key: 'confirm-delete',
            type: 'button',
            className: 'mc-btn danger',
            disabled: uiBusy,
            onClick: onDelete,
            children: t('serviceDeleteConfirm', { name: service.name || t('serviceDetailTitle') }),
          }))
          headerActions.push(h('button', {
            key: 'cancel-delete',
            type: 'button',
            className: 'mc-btn',
            disabled: uiBusy,
            onClick: onCancelDelete,
            children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('cancel') })],
          }))
        } else {
          headerActions.push(h('button', {
            key: 'delete',
            type: 'button',
            className: 'mc-btn danger',
            disabled: uiBusy,
            onClick: onRequestDelete,
            children: [h(ActionIcon, { key: 'icon', name: 'delete' }), h('span', { key: 'label', children: t('delete') })],
          }))
        }
      }

      const title = `${machine?.name ?? ''} / ${service.name || t('serviceDetailTitle')}`

      return h('div', { className: 'mc-editor' }, [
        h('div', { key: 'head', className: 'mc-editor-head' }, [
          h('button', {
            key: 'back',
            type: 'button',
            className: 'mc-btn',
            disabled: uiBusy,
            onClick: onBack,
            children: `← ${t('serviceBack')}`,
          }),
          h('div', { key: 'title', className: 'mc-editor-title', children: title }),
          h('div', { key: 'actions', className: 'mc-actions' }, headerActions),
        ]),

        h('div', { key: 'basic', className: 'mc-section' }, [
          h('h3', { key: 'h', children: t('serviceDetailTitle') }),
          h('div', { key: 'grid', className: 'mc-grid' }, [
            h(Field, { key: 'name', label: t('fieldServiceName') },
              h(TextInput, { value: service.name, placeholder: t('fieldServiceName'), ariaLabel: t('fieldServiceName'), onChange: value => onChange('name', value) })),
            h(Field, { key: 'kind', label: t('fieldServiceKind') },
              h(TextInput, { value: service.kind, placeholder: t('fieldServiceKind'), ariaLabel: t('fieldServiceKind'), onChange: value => onChange('kind', value) })),
            h(Field, { key: 'protocol', label: t('fieldServiceProtocol') },
              h(TextInput, { value: service.protocol, placeholder: t('fieldServiceProtocol'), ariaLabel: t('fieldServiceProtocol'), onChange: value => onChange('protocol', value) })),
            h(Field, { key: 'port', label: t('fieldServicePort') },
              h(TextInput, { value: service.port, placeholder: t('fieldServicePort'), ariaLabel: t('fieldServicePort'), onChange: value => onChange('port', value) })),
            h(Field, { key: 'endpoint', label: t('fieldServiceEndpoint'), wide: true },
              h(TextInput, { value: service.endpoint, placeholder: t('fieldServiceEndpoint'), ariaLabel: t('fieldServiceEndpoint'), onChange: value => onChange('endpoint', value) })),
            h(Field, {
              key: 'authMode',
              label: t('fieldServiceAuthMode'),
              hint: authModeValue === 'inherit' ? inheritHint : t('fieldServiceAuthHint'),
              wide: true,
            },
              h(SelectInput, {
                value: authModeValue,
                options: authModeOptions,
                ariaLabel: t('fieldServiceAuthMode'),
                onChange: value => onChange('authMode', value),
              })),
            authModeValue === 'own'
              ? h(Field, { key: 'authRef', label: t('fieldServiceAuthRef'), wide: true },
                  h(CredentialRefInput, {
                    value: service.authRef,
                    placeholder: t('fieldServiceAuthRef'),
                    ariaLabel: t('fieldServiceAuthRef'),
                    invalid: ownAuthRef.length > 0 && state?.authStatus?.[ownAuthRef]?.configured !== true,
                    disabled: uiBusy,
                    actionLabel: ownAuthRef.length > 0 && state?.authStatus?.[ownAuthRef]?.configured === true ? t('credentialUpdateShort') : t('credentialSetShort'),
                    onAction: () => onStartCredential(ownAuthRef),
                    onChange: value => onChange('authRef', value),
                  }))
              : null,
            h(Field, { key: 'description', label: t('fieldServiceDescription'), wide: true },
              h(TextArea, {
                value: service.description,
                rows: 2,
                placeholder: t('fieldServiceDescriptionPh'),
                ariaLabel: t('fieldServiceDescription'),
                onChange: value => onChange('description', value),
              })),
            h(Field, { key: 'usage', label: t('fieldServiceUsage'), wide: true },
              h(TextArea, {
                value: service.usage,
                rows: 4,
                placeholder: t('fieldServiceUsagePh'),
                ariaLabel: t('fieldServiceUsage'),
                onChange: value => onChange('usage', value),
              })),
            h(Field, { key: 'notes', label: t('fieldServiceNotes'), wide: true },
              h(TextArea, {
                value: service.notes,
                rows: 2,
                ariaLabel: t('fieldServiceNotes'),
                onChange: value => onChange('notes', value),
              })),
          ]),
        ]),

        h('div', { key: 'custom', className: 'mc-section' }, [
          h('h3', { key: 'h', children: t('fieldServiceCustom') }),
          h(CustomFields, { rows: service.custom, onChange: onChangeCustom, t }),
        ]),

        h('div', { key: 'bottom-actions', className: 'mc-actions mc-bottom-actions' }, [
          h('button', {
            key: 'save-bottom',
            type: 'button',
            className: 'mc-btn primary',
            disabled: uiBusy,
            onClick: onSave,
            children: [h(ActionIcon, { key: 'icon', name: 'save' }), h('span', { key: 'label', children: t('save') })],
          }),
        ]),
      ])
    }

    function collectMissingCredentialRefs(machine, state) {
      if (machine === null || machine === undefined || typeof machine !== 'object') return []
      const refs = []
      const seen = new Set()
      const add = raw => {
        const ref = typeof raw === 'string' ? raw.trim() : ''
        if (ref.length === 0 || seen.has(ref)) return
        if (state?.authStatus?.[ref]?.configured === true) return
        seen.add(ref)
        refs.push(ref)
      }
      for (const row of Array.isArray(machine.access) ? machine.access : []) {
        if (accessAuthTypeOf(row) === 'password') add(row?.authRef)
      }
      for (const service of Array.isArray(machine.services) ? machine.services : []) {
        if (String(service?.authMode ?? '') === 'own') add(service?.authRef)
      }
      return refs
    }

    function missingKeyPathRows(machine, keyStatus) {
      if (machine === null || machine === undefined || typeof machine !== 'object') return []
      const rows = Array.isArray(machine.access) ? machine.access : []
      const result = []
      rows.forEach((row, index) => {
        if (accessAuthTypeOf(row) !== 'privateKey') return
        const keyPath = typeof row?.keyPath === 'string' ? row.keyPath.trim() : ''
        if (keyPath.length === 0) return
        const status = keyStatus?.[keyPath]
        if (status === undefined || status.ok === true) return
        if (result.some(item => item.path === keyPath)) return
        result.push({ path: keyPath, rowIndex: index })
      })
      return result
    }

    function collectMissingKeyPaths(machine, keyStatus) {
      return missingKeyPathRows(machine, keyStatus).map(item => item.path)
    }

    function MissingCredentialsDialog({ dialog, t, credentialsAvailable, onSave, onClose, onPickKeyPath }) {
      const [values, setValues] = React.useState({})
      const [busyRef, setBusyRef] = React.useState(null)
      const [error, setError] = React.useState(null)
      const unavailable = credentialsAvailable === false
      const refs = Array.isArray(dialog.refs) ? dialog.refs : []
      const keyPaths = Array.isArray(dialog.keyPaths) ? dialog.keyPaths : []
      const save = async ref => {
        const value = typeof values[ref] === 'string' ? values[ref] : ''
        if (value.trim().length === 0) return
        setBusyRef(ref)
        setError(null)
        const failure = await onSave(ref, value)
        if (typeof failure === 'string' && failure.length > 0) setError(failure)
        else setValues(prev => ({ ...prev, [ref]: '' }))
        setBusyRef(null)
      }
      return h('div', { className: 'mc-modal-overlay' }, [
        h('div', { key: 'dialog', className: 'mc-modal mc-missing-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('missingCredTitle') }, [
          h('div', { key: 'head', className: 'mc-modal-head' }, [
            h('h3', { key: 'title', children: t('missingCredTitle') }),
          ]),
          h('div', { key: 'body', className: 'mc-modal-body' }, [
            refs.length === 0 ? null : h('div', { key: 'hint', className: 'mc-hint', children: t('missingCredHint', { name: dialog.machineName }) }),
            unavailable && refs.length > 0
              ? h('div', { key: 'unavailable', className: 'mc-status warn', children: t('missingCredUnavailable') })
              : null,
            ...refs.map((ref, index) => h('div', { key: ref, className: 'mc-missing-row' }, [
              h('div', { key: 'ref-line', className: 'mc-missing-ref-line' }, [
                h('span', { key: 'icon', className: 'mc-missing-warn', children: '⚠' }),
                h('code', { key: 'ref', className: 'mc-missing-ref', children: ref }),
              ]),
              h('div', { key: 'edit-line', className: 'mc-missing-edit' }, [
                h(SecretInput, {
                  key: 'value',
                  t,
                  autoFocus: index === 0,
                  value: typeof values[ref] === 'string' ? values[ref] : '',
                  placeholder: t('credentialValuePh'),
                  ariaLabel: t('credentialValuePh'),
                  disabled: busyRef !== null || unavailable,
                  autoComplete: 'new-password',
                  onChange: value => setValues(prev => ({ ...prev, [ref]: value })),
                }),
                h('button', {
                  key: 'save',
                  type: 'button',
                  className: 'mc-btn primary',
                  disabled: busyRef !== null || unavailable || (typeof values[ref] !== 'string' || values[ref].trim().length === 0),
                  onClick: () => save(ref),
                  children: t('missingCredSave'),
                }),
              ]),
            ])),
            keyPaths.length === 0 ? null : h('div', { key: 'key-hint', className: 'mc-hint', children: t('missingKeyHint', { name: dialog.machineName }) }),
            ...keyPaths.map(item => h('div', { key: `key-${item.path}`, className: 'mc-missing-row' }, [
              h('div', { key: 'ref-line', className: 'mc-missing-ref-line' }, [
                h('span', { key: 'icon', className: 'mc-missing-warn', children: '⚠' }),
                h('code', { key: 'path', className: 'mc-missing-ref', children: item.path }),
              ]),
              h('div', { key: 'edit-line', className: 'mc-missing-edit' }, [
                h('button', {
                  key: 'pick',
                  type: 'button',
                  className: 'mc-btn primary',
                  disabled: busyRef !== null,
                  onClick: () => { if (typeof onPickKeyPath === 'function') onPickKeyPath(item.rowIndex) },
                  children: t('missingKeyPick'),
                }),
              ]),
            ])),
            error !== null && error !== ''
              ? h('div', { key: 'error', className: 'mc-status error', role: 'alert', children: error })
              : null,
          ]),
          h('div', { key: 'foot', className: 'mc-modal-foot' }, [
            h('button', {
              key: 'later',
              type: 'button',
              className: 'mc-btn',
              disabled: busyRef !== null,
              onClick: onClose,
              children: t('missingCredLater'),
            }),
          ]),
        ]),
      ])
    }

    function ImportPreviewModal({ doc, t, mode, onModeChange, keepCredentialRefs, onKeepChange, busy, error, onConfirm, onCancel }) {
      const preview = doc.preview ?? {}
      const exportedFrom = preview.exportedFrom ?? {}
      const fromText = [exportedFrom.machineName, exportedFrom.hostname].filter(item => typeof item === 'string' && item.length > 0).join(' · ') || '—'
      const matched = Array.isArray(preview.mergeMatches) ? preview.mergeMatches.length : 0
      const added = Math.max(0, (preview.machineCount ?? 0) - matched)
      const localLine = preview.localMatch?.found === true
        ? t('importLocalFound', { name: preview.localMatch.name, hostname: preview.localMatch.hostname })
        : preview.existingLocal !== null && preview.existingLocal !== undefined
          ? t('importLocalMissing', { hostname: preview.localMatch?.hostname ?? '' })
          : t('importLocalMissingNoExisting', { hostname: preview.localMatch?.hostname ?? '' })
      const refs = Array.isArray(preview.credentialRefs) ? preview.credentialRefs : []
      const keyPaths = Array.isArray(preview.keyPaths) ? preview.keyPaths : []
      const conflicts = Array.isArray(preview.nameConflicts) ? preview.nameConflicts : []
      const settings = preview.settings
      const aiText = settings?.aiConfig?.provider ? `${settings.aiConfig.provider} / ${settings.aiConfig.model}` : t('importSettingsAiNone')
      return h('div', { className: 'mc-modal-overlay' }, [
        h('div', { key: 'dialog', className: 'mc-modal mc-import-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('importPreviewTitle') }, [
          h('div', { key: 'head', className: 'mc-modal-head' }, [
            h('h3', { key: 'title', children: t('importPreviewTitle') }),
          ]),
          h('div', { key: 'body', className: 'mc-modal-body' }, [
            h('div', { key: 'source', className: 'mc-import-meta' }, [
              h('div', { key: 'from', className: 'mc-hint', children: t('importSource', { from: fromText }) }),
              preview.exportedAt
                ? h('div', { key: 'time', className: 'mc-hint', children: t('importExportedAt', { time: preview.exportedAt }) })
                : null,
            ]),
            h('div', { key: 'local', className: `mc-import-local${preview.localMatch?.found === true ? ' ok' : ' warn'}`, children: localLine }),
            h('div', { key: 'machines', className: 'mc-import-block' }, [
              h('div', { key: 'label', className: 'mc-import-label', children: t('importMachines', { count: preview.machineCount ?? 0 }) }),
              h('div', { key: 'chips', className: 'mc-import-machine-list' }, (Array.isArray(preview.machines) ? preview.machines : []).map(machine =>
                h('span', { key: `${machine.name}-${machine.hostname}`, className: 'mc-import-machine-chip', title: machine.hostname, children: `${machine.name}${machine.hostname ? ` · ${machine.hostname}` : ''}` }))),
            ]),
            h('div', { key: 'mode', className: 'mc-import-block' }, [
              h('div', { key: 'label', className: 'mc-import-label', children: t('importMode') }),
              h('div', { key: 'options', className: 'mc-import-options' }, [
                h('button', {
                  key: 'merge',
                  type: 'button',
                  className: `mc-import-option${mode === 'merge' ? ' active' : ''}`,
                  'aria-pressed': mode === 'merge' ? 'true' : 'false',
                  disabled: busy,
                  onClick: () => onModeChange('merge'),
                  children: [
                    h('strong', { key: 'title', children: t('importModeMerge') }),
                    h('span', { key: 'hint', children: t('importModeMergeHint') }),
                  ],
                }),
                h('button', {
                  key: 'overwrite',
                  type: 'button',
                  className: `mc-import-option${mode === 'overwrite' ? ' active' : ''}`,
                  'aria-pressed': mode === 'overwrite' ? 'true' : 'false',
                  disabled: busy,
                  onClick: () => onModeChange('overwrite'),
                  children: [
                    h('strong', { key: 'title', children: t('importModeOverwrite') }),
                    h('span', { key: 'hint', children: t('importModeOverwriteHint') }),
                  ],
                }),
              ]),
              mode === 'overwrite' && (preview.existingCount ?? 0) > 0
                ? h('div', { key: 'existing', className: 'mc-status warn', children: t('importExistingWarning', { count: preview.existingCount }) })
                : null,
              mode === 'merge'
                ? h('div', { key: 'merge-summary', className: 'mc-hint', children: t('importMergeSummary', { matched, added }) })
                : null,
              conflicts.length > 0
                ? h('div', { key: 'conflicts', className: 'mc-status error', role: 'alert', children: t('importNameConflicts', { list: conflicts.map(item => `${item.imported} / ${item.existingHostname}`).join('、') }) })
                : null,
            ]),
            h('div', { key: 'keep', className: 'mc-import-block' }, [
              h('label', { key: 'check', className: 'mc-import-check' }, [
                h('input', {
                  key: 'box',
                  type: 'checkbox',
                  checked: keepCredentialRefs === true,
                  disabled: busy,
                  onChange: event => onKeepChange(event.target.checked === true),
                }),
                h('span', { key: 'text', children: t('importKeepRefs') }),
              ]),
              h('div', { key: 'hint', className: 'mc-hint', children: t('importKeepRefsHint') }),
            ]),
            h('div', { key: 'creds', className: 'mc-import-block' }, [
              h('div', { key: 'label', className: 'mc-import-label', children: refs.length > 0 ? t('importCredentials', { count: refs.length }) : t('importNoCredentials') }),
              ...(refs.length > 0 ? refs.map(item => h('div', { key: item.ref, className: 'mc-import-cred-row' }, [
                h('code', { key: 'ref', className: 'mc-import-cred-ref', children: item.ref }),
                h('span', { key: 'badge', className: `mc-import-cred-badge ${item.configured ? 'ok' : 'miss'}`, children: item.configured ? t('importCredConfigured') : t('importCredMissing') }),
              ])) : []),
            ]),
            h('div', { key: 'keypaths', className: 'mc-import-block' }, [
              h('div', { key: 'label', className: 'mc-import-label', children: keyPaths.length > 0 ? t('importKeyPaths', { count: keyPaths.length }) : t('importNoKeyPaths') }),
              ...(keyPaths.length > 0 ? keyPaths.map(item => h('div', { key: `path-${item.path}`, className: 'mc-import-cred-row' }, [
                h('code', { key: 'path', className: 'mc-import-cred-ref', children: item.path }),
                h('span', {
                  key: 'badge',
                  className: `mc-import-cred-badge ${item.valid === true ? 'ok' : 'miss'}`,
                  children: item.valid === true
                    ? t('importKeyPathValid')
                    : item.valid === false
                      ? t('importKeyPathInvalid')
                      : t('importKeyPathUnknown'),
                }),
              ])) : []),
            ]),
            h('div', { key: 'settings', className: 'mc-import-block' }, [
              h('div', { key: 'text', className: 'mc-hint', children: settings !== null && settings !== undefined
                ? t('importSettings', {
                    fields: settings.customFieldCount ?? 0,
                    locales: (settings.promptOverrideLocales ?? []).length > 0 ? settings.promptOverrideLocales.join('、') : '0',
                    ai: aiText,
                  })
                : t('importSettingsNone') }),
            ]),
            error !== null && error !== ''
              ? h('div', { key: 'error', className: 'mc-status error', role: 'alert', children: error })
              : null,
          ]),
          h('div', { key: 'foot', className: 'mc-modal-foot' }, [
            h('button', { key: 'cancel', type: 'button', className: 'mc-btn', disabled: busy, onClick: onCancel, children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('cancel') })] }),
            h('button', {
              key: 'confirm',
              type: 'button',
              className: 'mc-btn primary',
              disabled: busy || conflicts.length > 0,
              onClick: onConfirm,
              children: busy ? t('importImporting') : t('importConfirm'),
            }),
          ]),
        ]),
      ])
    }

    function LandropReceiveModal(props) {
      const { t, onClose, onSummaryChange } = props
      const [state, setState] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [clock, setClock] = React.useState(() => Date.now())
      const mountedRef = React.useRef(true)
      const syncSummary = next => {
        if (typeof onSummaryChange === 'function' && next !== null && typeof next === 'object') onSummaryChange(next)
      }

      React.useEffect(() => {
        const timer = setInterval(() => setClock(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [])

      React.useEffect(() => {
        mountedRef.current = true
        const refresh = async () => {
          try {
            const payload = await apiGet('/landrop/state')
            if (mountedRef.current && payload?.state && typeof payload.state === 'object') {
              setState(payload.state)
              setError('')
              syncSummary(payload.state)
            }
          } catch (cause) {
            if (mountedRef.current) setError(String(cause?.message ?? cause))
          }
        }
        refresh()
        const timer = setInterval(refresh, 1800)
        return () => {
          mountedRef.current = false
          clearInterval(timer)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      const toggleEnabled = async () => {
        if (state === null || busy === true) return
        setBusy(true)
        setError('')
        try {
          const payload = await apiPost('/landrop/enabled', { enabled: state.enabled !== true })
          if (mountedRef.current && payload?.state) {
            setState(payload.state)
            syncSummary(payload.state)
          }
        } catch (cause) {
          if (mountedRef.current) setError(String(cause?.message ?? cause))
        } finally {
          if (mountedRef.current) setBusy(false)
        }
      }

      const updateTrust = async (fingerprint, action) => {
        if (busy === true) return
        setBusy(true)
        setError('')
        try {
          const payload = await apiPost('/landrop/trust', { fingerprint, action })
          if (mountedRef.current && payload?.state) {
            setState(payload.state)
            syncSummary(payload.state)
          }
        } catch (cause) {
          if (mountedRef.current) setError(`${t('landropActionFailed')}：${String(cause?.message ?? cause)}`)
        } finally {
          if (mountedRef.current) setBusy(false)
        }
      }

      const enabled = state?.enabled === true
      const listening = state?.listening === true
      const trusted = Array.isArray(state?.trusted) ? state.trusted : []
      const blocked = Array.isArray(state?.blocked) ? state.blocked : []
      const recent = Array.isArray(state?.recent) ? state.recent : []
      const enabledUntil = typeof state?.enabledUntil === 'number' ? state.enabledUntil : 0
      const remainingMs = enabled && enabledUntil > 0 ? Math.max(0, enabledUntil - clock) : 0
      const totalSeconds = Math.ceil(remainingMs / 1000)
      const remainingText = `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`

      return h('div', { className: 'mc-modal-overlay' }, [
        h('div', { key: 'dialog', className: 'mc-modal mc-landrop-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('landropReceiveTitle') }, [
          h('div', { key: 'head', className: 'mc-modal-head' }, [
            h('h3', { key: 'title', children: t('landropReceiveTitle') }),
          ]),
          h('div', { key: 'body', className: 'mc-modal-body' }, [
            h('div', { key: 'receive', className: 'mc-landrop-section' }, [
              h(ToggleSwitch, {
                key: 'toggle',
                checked: enabled,
                disabled: busy === true || state === null,
                onChange: () => { toggleEnabled().catch(() => {}) },
                label: t('landropReceiveToggle'),
                ariaLabel: t('landropReceiveToggle'),
              }),
              h('div', { key: 'hint', className: 'mc-hint', children: t('landropReceiveHint') }),
              h('div', { key: 'status', className: `mc-status ${state?.listenError ? 'warn' : enabled && listening ? 'ok' : ''}` }, [
                state?.listenError
                  ? t('landropListeningError', { msg: state.listenError })
                  : enabled
                    ? (listening ? t('landropListeningOkWithTime', { time: remainingText }) : t('landropStarting'))
                    : t('landropListeningOff'),
              ]),
              h('div', { key: 'fp', className: 'mc-hint', title: state?.fingerprint ?? '' }, [
                t('landropFingerprint', { fp: state?.shortFingerprint ?? '…' }),
              ]),
            ]),
            trusted.length === 0 ? null : h('div', { key: 'trusted', className: 'mc-landrop-section mc-landrop-inline-list' }, [
              h('div', { key: 'label', className: 'mc-landrop-label', children: t('landropTrustedTitle') }),
              ...trusted.map(entry => h('div', { key: entry.fingerprint, className: 'mc-landrop-inline-row' }, [
                h('span', { key: 'text', children: `${entry.name || t('noName')}${entry.hostname ? ` · ${entry.hostname}` : ''} · ${entry.shortFingerprint}` }),
                h('button', {
                  key: 'remove',
                  type: 'button',
                  className: 'mc-link-btn',
                  disabled: busy === true,
                  onClick: () => updateTrust(entry.fingerprint, 'untrust'),
                  children: t('landropRemove'),
                }),
              ])),
            ]),
            blocked.length === 0 ? null : h('div', { key: 'blocked', className: 'mc-landrop-section mc-landrop-inline-list' }, [
              h('div', { key: 'label', className: 'mc-landrop-label', children: t('landropBlockedTitle') }),
              ...blocked.map(entry => h('div', { key: entry.fingerprint, className: 'mc-landrop-inline-row' }, [
                h('span', { key: 'text', children: `${entry.name || t('noName')}${entry.hostname ? ` · ${entry.hostname}` : ''} · ${entry.shortFingerprint}` }),
                h('button', {
                  key: 'unblock',
                  type: 'button',
                  className: 'mc-link-btn',
                  disabled: busy === true,
                  onClick: () => updateTrust(entry.fingerprint, 'unblock'),
                  children: t('landropUnblock'),
                }),
              ])),
            ]),
            h('div', { key: 'recent', className: 'mc-landrop-section mc-landrop-inline-list' }, [
              h('div', { key: 'label', className: 'mc-landrop-label', children: t('landropRecentTitle') }),
              recent.length === 0
                ? h('div', { key: 'none', className: 'mc-hint', children: t('landropRecentNone') })
                : recent.map(entry => h('div', { key: entry.id, className: 'mc-landrop-inline-row', title: entry.backupDir || '' }, [
                    h('span', {
                      key: 'text',
                      children: t('landropRecentItem', {
                        time: entry.at ? new Date(entry.at).toLocaleString() : '',
                        name: entry.senderName || '—',
                        count: entry.machineCount ?? 0,
                        kind: entry.kind === 'auto' ? t('landropKindAuto') : t('landropKindManual'),
                      }),
                    }),
                  ])),
            ]),
            error === '' ? null : h('div', { key: 'error', className: 'mc-status error', role: 'alert', children: error }),
          ]),
          h('div', { key: 'foot', className: 'mc-modal-foot' }, [
            h('button', {
              key: 'close',
              type: 'button',
              className: 'mc-btn',
              disabled: busy === true,
              onClick: onClose,
              children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('close') })],
            }),
          ]),
        ]),
      ])
    }

    function windowsAuxPhaseText(t, phase) {
      if (phase === 'waiting-admin') return t('windowsAuxPhaseWaitingAdmin')
      if (phase === 'download') return t('windowsAuxPhaseDownload')
      if (phase === 'install') return t('windowsAuxPhaseInstall')
      if (phase === 'service') return t('windowsAuxPhaseService')
      if (phase === 'firewall') return t('windowsAuxPhaseFirewall')
      if (phase === 'keys') return t('windowsAuxPhaseKeys')
      if (phase === 'verify') return t('windowsAuxPhaseVerify')
      if (phase === 'done') return t('windowsAuxPhaseDone')
      if (phase === 'failed') return t('windowsAuxPhaseFailed')
      return t('windowsAuxPhaseUnknown')
    }

    function WindowsAuxModal(props) {
      const { t, onClose } = props
      const [status, setStatus] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [loadError, setLoadError] = React.useState('')
      const [actionError, setActionError] = React.useState('')
      const mountedRef = React.useRef(true)

      React.useEffect(() => {
        mountedRef.current = true
        const refresh = async () => {
          try {
            const payload = await apiGet('/windows/aux/status')
            if (mountedRef.current && payload !== null && typeof payload === 'object') {
              setStatus(payload)
              setLoadError('')
            }
          } catch (cause) {
            if (mountedRef.current) setLoadError(`${t('windowsAuxLoadFailed')}：${String(cause?.message ?? cause)}`)
          }
        }
        refresh()
        const timer = setInterval(refresh, 1500)
        return () => {
          mountedRef.current = false
          clearInterval(timer)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      const supported = status === null ? true : status.supported !== false
      const ssh = status?.ssh ?? null
      const job = status?.job ?? null
      const jobRunning = job?.state === 'running'
      const installing = busy === true || jobRunning === true
      const installed = ssh?.installed === true

      const onInstall = async () => {
        if (installing === true) return
        setBusy(true)
        setActionError('')
        try {
          const payload = await apiPost('/windows/aux/ssh/install', {})
          if (mountedRef.current && payload !== null && typeof payload === 'object') setStatus(payload)
        } catch (cause) {
          if (mountedRef.current) setActionError(`${t('windowsAuxInstallStartFailed')}：${String(cause?.message ?? cause)}`)
        } finally {
          if (mountedRef.current) setBusy(false)
        }
      }

      let sshText = t('windowsSshStateUnknown')
      let sshClass = ''
      if (ssh !== null) {
        if (ssh.service === 'running') {
          sshText = ssh.listening === true ? t('windowsSshStateRunningListening') : t('windowsSshStateRunning')
          sshClass = 'ok'
        } else if (ssh.service === 'stopped') {
          sshText = t('windowsSshStateStopped')
          sshClass = 'warn'
        } else if (ssh.service === 'absent') {
          sshText = t('windowsSshStateAbsent')
        }
      }

      let jobNode = null
      if (job !== null && typeof job === 'object') {
        let jobText = ''
        let jobClass = ''
        if (job.state === 'running') {
          jobText = windowsAuxPhaseText(t, job.phase)
        } else if (job.state === 'succeeded') {
          jobText = t('windowsAuxJobDone')
          jobClass = 'ok'
        } else if (job.state === 'cancelled') {
          jobText = t('windowsAuxJobCancelled')
          jobClass = 'warn'
        } else {
          jobText = `${t('windowsAuxJobFailed')}：${job.error || ''}`
          jobClass = 'error'
        }
        jobNode = h('div', {
          key: 'job',
          className: `mc-status ${jobClass}`.trim(),
          'data-mc-job-state': job.state,
          role: job.state === 'failed' ? 'alert' : 'status',
          children: jobText,
        })
      }

      const installLabel = installing === true
        ? t('windowsSshInstallingAction')
        : (installed === true ? t('windowsSshRepairAction') : t('windowsSshInstallAction'))

      const login = status?.login ?? null
      const loginUser = typeof login?.username === 'string' ? login.username.trim() : ''
      const loginAddresses = Array.isArray(login?.addresses) ? login.addresses : []
      const primaryAddress = loginAddresses.find(item => item !== null && typeof item === 'object' && typeof item.address === 'string' && item.address.trim().length > 0)
      const sshCommand = loginUser.length > 0 && primaryAddress !== undefined
        ? `ssh ${loginUser}@${primaryAddress.address.trim()}`
        : t('windowsAuxLoginCommandFallback')
      const loginGuide = status === null || supported === true
        ? h('div', { key: 'login-guide', className: 'mc-aux-guide' }, [
            h('div', { key: 'title', className: 'mc-aux-guide-title', children: t('windowsAuxLoginTitle') }),
            h('div', { key: 'connect-hint', className: 'mc-hint', children: t('windowsAuxLoginConnectHint') }),
            h('code', { key: 'command', className: 'mc-aux-command', children: sshCommand }),
            loginUser.length > 0
              ? h('div', { key: 'current-user', className: 'mc-hint', children: t('windowsAuxLoginCurrentUser', { user: loginUser }) })
              : null,
            h('div', { key: 'account-title', className: 'mc-aux-guide-subtitle', children: t('windowsAuxLoginAccountTitle') }),
            h('div', { key: 'microsoft', className: 'mc-aux-guide-item' }, [
              h('div', { key: 'title', className: 'mc-aux-guide-label', children: t('windowsAuxLoginMicrosoftTitle') }),
              h('div', { key: 'text', className: 'mc-hint', children: t('windowsAuxLoginMicrosoftText') }),
            ]),
            h('div', { key: 'local', className: 'mc-aux-guide-item' }, [
              h('div', { key: 'title', className: 'mc-aux-guide-label', children: t('windowsAuxLoginLocalTitle') }),
              h('div', { key: 'text', className: 'mc-hint', children: t('windowsAuxLoginLocalText') }),
            ]),
            h('div', { key: 'public-key', className: 'mc-aux-guide-item' }, [
              h('div', { key: 'title', className: 'mc-aux-guide-label', children: t('windowsAuxLoginKeyTitle') }),
              h('div', { key: 'text', className: 'mc-hint', children: t('windowsAuxLoginKeyText') }),
            ]),
            h('div', { key: 'note', className: 'mc-aux-guide-note', children: t('windowsAuxLoginNote') }),
          ])
        : null

      return h('div', { className: 'mc-modal-overlay' }, [
        h('div', { key: 'dialog', className: 'mc-modal mc-windows-aux-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('windowsAuxTitle') }, [
          h('div', { key: 'head', className: 'mc-modal-head' }, [
            h('span', { key: 'logo', className: 'mc-windows-aux-logo' }, [h(WindowsLogoIcon, { key: 'windows', size: 18 })]),
            h('h3', { key: 'title', children: t('windowsAuxTitle') }),
          ]),
          h('div', { key: 'body', className: 'mc-modal-body' }, [
            status === null ? h('div', { key: 'loading', className: 'mc-hint', children: t('windowsAuxLoading') }) : null,
            status !== null && supported !== true
              ? h('div', { key: 'unsupported', className: 'mc-status warn', children: t('windowsAuxSshUnsupported') })
              : null,
            status === null || supported === true
              ? h('div', { key: 'hint', className: 'mc-hint', children: t('windowsAuxHint') })
              : null,
            status === null || supported === true
              ? h('div', { key: 'ssh-item', className: 'mc-aux-item' }, [
                  h('div', { key: 'row', className: 'mc-aux-item-row' }, [
                    h('div', { key: 'info', className: 'mc-aux-item-info' }, [
                      h('div', { key: 'title', className: 'mc-aux-item-title', children: t('windowsSshInstallTitle') }),
                      h('div', { key: 'desc', className: 'mc-hint', children: t('windowsSshInstallDesc') }),
                    ]),
                    h('button', {
                      key: 'install',
                      type: 'button',
                      className: 'mc-btn accent',
                      disabled: installing === true || status === null,
                      onClick: () => { onInstall().catch(() => {}) },
                      children: installLabel,
                    }),
                  ]),
                  h('div', { key: 'ssh-state', className: `mc-status ${sshClass}`.trim(), role: 'status' }, [
                    h('span', {
                      key: 'dot',
                      className: `mc-aux-dot${ssh?.service === 'running' && ssh?.listening === true ? ' on' : ssh?.service === 'stopped' ? ' warn' : ''}`,
                      'aria-hidden': true,
                    }),
                    h('span', { key: 'text', children: sshText }),
                  ]),
                  h('div', { key: 'uac-hint', className: 'mc-hint', children: t('windowsSshUacHint') }),
                  jobNode,
                ])
              : null,
            loginGuide,
            loadError === '' ? null : h('div', { key: 'load-error', className: 'mc-status error', role: 'alert', children: loadError }),
            actionError === '' ? null : h('div', { key: 'action-error', className: 'mc-status error', role: 'alert', children: actionError }),
          ]),
          h('div', { key: 'foot', className: 'mc-modal-foot' }, [
            h('button', {
              key: 'close',
              type: 'button',
              className: 'mc-btn',
              onClick: onClose,
              children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('close') })],
            }),
          ]),
        ]),
      ])
    }

    function LandropModal(props) {
      const { t, machines, onClose } = props
      const machineList = Array.isArray(machines) ? machines : []
      const [step, setStep] = React.useState('machines')
      const [state, setState] = React.useState(null)
      const [devices, setDevices] = React.useState([])
      const [scanning, setScanning] = React.useState(false)
      const [scanError, setScanError] = React.useState('')
      const [selectedDevices, setSelectedDevices] = React.useState([])
      const [selectedMachines, setSelectedMachines] = React.useState([])
      const [sendError, setSendError] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [loadError, setLoadError] = React.useState('')
      const [dismissedJobId, setDismissedJobId] = React.useState('')
      const [manualHost, setManualHost] = React.useState('')
      const [manualBusy, setManualBusy] = React.useState(false)
      const mountedRef = React.useRef(true)
      const machineKey = machineList.map(machine => machine.id).join(',')

      React.useEffect(() => {
        mountedRef.current = true
        return () => { mountedRef.current = false }
      }, [])

      React.useEffect(() => {
        setSelectedMachines(prev => {
          const ids = new Set(machineList.map(machine => machine.id))
          return prev.filter(id => ids.has(id))
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [machineKey])

      const applyState = payload => {
        if (mountedRef.current && payload?.state && typeof payload.state === 'object') setState(payload.state)
      }
      const refreshState = async () => {
        const payload = await apiGet('/landrop/state')
        applyState(payload)
      }
      const runScan = async () => {
        if (!mountedRef.current) return
        setScanning(true)
        setScanError('')
        try {
          const payload = await apiPost('/landrop/scan', {})
          if (!mountedRef.current) return
          applyState(payload)
          const list = Array.isArray(payload.devices) ? payload.devices : []
          setDevices(list)
          if (typeof payload.error === 'string' && payload.error.length > 0) setScanError(payload.error)
          setSelectedDevices(prev => prev.filter(id => list.some(device => device.deviceId === id)))
        } catch (cause) {
          if (mountedRef.current) {
            setDevices([])
            setScanError(String(cause?.message ?? cause))
          }
        } finally {
          if (mountedRef.current) setScanning(false)
        }
      }
      const lookupManual = async () => {
        if (busy === true || manualBusy === true) return
        const hostValue = manualHost.trim()
        if (hostValue.length === 0) {
          setScanError(t('landropManualInvalid'))
          return
        }
        setManualBusy(true)
        setScanError('')
        try {
          const payload = await apiPost('/landrop/scan', { host: hostValue })
          if (!mountedRef.current) return
          applyState(payload)
          const list = Array.isArray(payload.devices) ? payload.devices : []
          if (list.length === 0) {
            setScanError(typeof payload.error === 'string' && payload.error.length > 0 ? payload.error : t('landropNoDevices'))
          } else {
            setDevices(prev => {
              const map = new Map(prev.map(device => [device.deviceId, device]))
              for (const device of list) map.set(device.deviceId, device)
              return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
            })
            setManualHost('')
          }
        } catch (cause) {
          if (mountedRef.current) setScanError(String(cause?.message ?? cause))
        } finally {
          if (mountedRef.current) setManualBusy(false)
        }
      }

      React.useEffect(() => {
        mountedRef.current = true
        refreshState().catch(cause => { if (mountedRef.current) setLoadError(String(cause?.message ?? cause)) })
        const timer = setInterval(() => { refreshState().catch(() => {}) }, 1500)
        return () => {
          mountedRef.current = false
          clearInterval(timer)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      const toggleDevice = deviceId => setSelectedDevices(prev => prev.includes(deviceId) ? prev.filter(id => id !== deviceId) : [...prev, deviceId])
      const toggleMachine = machineId => setSelectedMachines(prev => prev.includes(machineId) ? prev.filter(id => id !== machineId) : [...prev, machineId])
      const allMachinesSelected = machineList.length > 0 && machineList.every(machine => selectedMachines.includes(machine.id))
      const toggleAllMachines = () => setSelectedMachines(allMachinesSelected ? [] : machineList.map(machine => machine.id))
      const goNext = () => {
        if (busy === true) return
        if (selectedMachines.length === 0) {
          setSendError(t('landropNeedMachines'))
          return
        }
        setSendError('')
        setStep('devices')
        runScan().catch(() => {})
      }
      const goBack = () => {
        if (busy === true) return
        setSendError('')
        setDismissedJobId(state?.job?.id ?? '')
        setStep('machines')
      }
      const send = async () => {
        if (busy === true) return
        if (selectedDevices.length === 0) {
          setSendError(t('landropNeedDevices'))
          return
        }
        if (selectedMachines.length === 0) {
          setSendError(t('landropNeedMachines'))
          return
        }
        setBusy(true)
        setSendError('')
        try {
          const payload = await apiPost('/landrop/send', { deviceIds: selectedDevices, machineIds: selectedMachines })
          applyState(payload)
        } catch (cause) {
          if (mountedRef.current) setSendError(`${t('landropSendFailed')}：${String(cause?.message ?? cause)}`)
        } finally {
          if (mountedRef.current) setBusy(false)
        }
      }

      const statusLabel = status => {
        const map = {
          pending: 'landropStatusPending',
          waiting: 'landropStatusWaiting',
          accepted: 'landropStatusAccepted',
          rejected: 'landropStatusRejected',
          blocked: 'landropStatusBlocked',
          timeout: 'landropStatusTimeout',
          duplicate: 'landropStatusDuplicate',
          invalid: 'landropStatusInvalid',
        }
        return t(map[status] ?? 'landropStatusFailed')
      }

      const job = state?.job ?? null
      const jobRunning = job?.status === 'running'
      const jobTargets = Array.isArray(job?.targets) ? job.targets : []
      const selectedMachineNames = machineList.filter(machine => selectedMachines.includes(machine.id)).map(machine => machine.name || t('noName'))
      const summaryNames = selectedMachineNames.length > 6
        ? `${selectedMachineNames.slice(0, 6).join(', ')}…`
        : selectedMachineNames.join(', ')

      const loadErrorNode = loadError === ''
        ? null
        : h('div', { key: 'load-error', className: 'mc-status error', role: 'alert', children: loadError })
      const sendErrorNode = sendError === ''
        ? null
        : h('div', { key: 'send-error', className: 'mc-status error', role: 'alert', children: sendError })

      const machineRows = machineList.map(machine => h('label', { key: machine.id, className: 'mc-landrop-item' }, [
        h('input', {
          key: 'box',
          type: 'checkbox',
          checked: selectedMachines.includes(machine.id),
          disabled: busy === true,
          onChange: () => toggleMachine(machine.id),
        }),
        h('span', { key: 'text', className: 'mc-landrop-item-text' }, [
          h('span', { key: 'name', children: machine.name || t('noName') }),
          h('span', { key: 'meta', className: 'mc-landrop-item-meta', children: machine.hostname ? machine.hostname : t('noHostname') }),
        ]),
      ]))

      const machinesSection = h('div', { key: 'machines', className: 'mc-landrop-section' }, [
        h('div', { key: 'head', className: 'mc-landrop-row-head' }, [
          h('span', { key: 'label', className: 'mc-landrop-label', children: t('landropMachinesTitle') }),
          h('label', { key: 'all', className: 'mc-import-check' }, [
            h('input', {
              key: 'box',
              type: 'checkbox',
              checked: allMachinesSelected,
              disabled: busy === true || machineList.length === 0,
              onChange: toggleAllMachines,
            }),
            h('span', { key: 'text', children: t('landropSelectAll') }),
          ]),
        ]),
        machineList.length === 0
          ? h('div', { key: 'empty', className: 'mc-hint', children: t('emptyList') })
          : h('div', { key: 'list', className: 'mc-landrop-list' }, machineRows),
        h('div', { key: 'hint', className: 'mc-hint', children: t('landropSendHint') }),
      ])

      const devicesSection = h('div', { key: 'devices', className: 'mc-landrop-section' }, [
        h('div', { key: 'head', className: 'mc-landrop-row-head' }, [
          h('span', { key: 'label', className: 'mc-landrop-label', children: t('landropDevicesTitle') }),
          h('button', {
            key: 'rescan',
            type: 'button',
            className: 'mc-btn',
            disabled: scanning === true || busy === true,
            onClick: () => { runScan().catch(() => {}) },
            children: scanning === true ? t('landropScanningShort') : t('landropRescan'),
          }),
        ]),
        h('div', { key: 'hint', className: 'mc-hint', children: t('landropDevicesHint') }),
        h('div', { key: 'manual-label', className: 'mc-import-label', children: t('landropManualLabel') }),
        h('div', { key: 'manual', className: 'mc-landrop-manual' }, [
          h(TextInput, {
            key: 'input',
            value: manualHost,
            placeholder: t('landropManualPh'),
            ariaLabel: t('landropManualLabel'),
            disabled: busy === true || manualBusy === true || scanning === true,
            onChange: setManualHost,
          }),
          h('button', {
            key: 'go',
            type: 'button',
            className: 'mc-btn',
            disabled: busy === true || manualBusy === true || scanning === true || manualHost.trim().length === 0,
            onClick: () => { lookupManual().catch(() => {}) },
            children: manualBusy === true ? t('landropScanningShort') : t('landropManualGo'),
          }),
        ]),
        scanError === '' ? null : h('div', { key: 'scan-error', className: 'mc-status warn', children: scanError }),
        devices.length === 0
          ? h('div', { key: 'empty', className: 'mc-hint', children: scanning === true ? t('landropScanning') : t('landropNoDevices') })
          : h('div', { key: 'list', className: 'mc-landrop-list' }, devices.map(device => h('label', { key: device.deviceId, className: 'mc-landrop-item' }, [
              h('input', {
                key: 'box',
                type: 'checkbox',
                checked: selectedDevices.includes(device.deviceId),
                disabled: busy === true,
                onChange: () => toggleDevice(device.deviceId),
              }),
              h('span', { key: 'text', className: 'mc-landrop-item-text' }, [
                h('span', {
                  key: 'meta',
                  children: t('landropDeviceMeta', {
                    name: device.name || t('noName'),
                    hostname: device.hostname || t('noHostname'),
                    address: device.address,
                    fp: device.shortFingerprint,
                  }),
                }),
              ]),
            ]))),
      ])

      const jobSection = job === null || job.id === dismissedJobId ? null : h('div', { key: 'job', className: 'mc-landrop-section' }, [
        h('div', { key: 'label', className: 'mc-landrop-label', children: t('landropJobTitle') }),
        h('div', { key: 'list', className: 'mc-landrop-inline-list' }, jobTargets.map(target => h('div', { key: target.deviceId, className: 'mc-landrop-job-row' }, [
          h('div', { key: 'top', className: 'mc-landrop-inline-row' }, [
            h('span', { key: 'name', children: `${target.name || t('noName')}${target.hostname ? ` · ${target.hostname}` : ''}` }),
            h('span', { key: 'status', className: `mc-landrop-status ${target.status}`, children: statusLabel(target.status) }),
          ]),
          target.message ? h('div', { key: 'msg', className: 'mc-landrop-job-msg', children: target.message }) : null,
        ]))),
      ])

      const bodyChildren = step === 'machines'
        ? [loadErrorNode, machinesSection, sendErrorNode]
        : [
            loadErrorNode,
            h('div', { key: 'summary', className: 'mc-landrop-section' }, [
              h('div', { key: 'label', className: 'mc-landrop-label', children: t('landropMachinesTitle') }),
              h('div', { key: 'text', className: 'mc-hint', children: t('landropSelectedSummary', { count: selectedMachineNames.length, names: summaryNames }) }),
            ]),
            devicesSection,
            jobSection,
            sendErrorNode,
          ]

      const footerChildren = step === 'machines'
        ? [
            h('button', {
              key: 'cancel',
              type: 'button',
              className: 'mc-btn',
              disabled: busy === true,
              onClick: onClose,
              children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('cancel') })],
            }),
            h('button', {
              key: 'next',
              type: 'button',
              className: 'mc-btn primary',
              disabled: busy === true || selectedMachines.length === 0,
              onClick: goNext,
              children: [h(ActionIcon, { key: 'icon', name: 'landrop' }), h('span', { key: 'label', children: t('landropNextWithCount', { count: selectedMachines.length }) })],
            }),
          ]
        : [
            h('button', {
              key: 'back',
              type: 'button',
              className: 'mc-btn',
              disabled: busy === true || jobRunning === true,
              onClick: goBack,
              children: t('landropBack'),
            }),
            h('button', {
              key: 'close',
              type: 'button',
              className: 'mc-btn',
              disabled: busy === true,
              onClick: onClose,
              children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('cancel') })],
            }),
            h('button', {
              key: 'send',
              type: 'button',
              className: 'mc-btn primary',
              disabled: busy === true || jobRunning === true,
              onClick: send,
              children: [h(ActionIcon, { key: 'icon', name: 'landrop' }), h('span', { key: 'label', children: busy === true || jobRunning === true ? t('landropSending') : t('landropSend') })],
            }),
          ]

      return h('div', { className: 'mc-modal-overlay' }, [
        h('div', {
          key: 'dialog',
          className: 'mc-modal mc-landrop-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': step === 'machines' ? t('landropPickMachinesTitle') : t('landropPickDevicesTitle'),
        }, [
          h('div', { key: 'head', className: 'mc-modal-head' }, [
            h('h3', { key: 'title', children: step === 'machines' ? t('landropPickMachinesTitle') : t('landropPickDevicesTitle') }),
          ]),
          h('div', { key: 'body', className: 'mc-modal-body' }, bodyChildren),
          h('div', { key: 'foot', className: 'mc-modal-foot' }, footerChildren),
        ]),
      ])
    }

    function LandropIncomingOverlay(props) {
      const { t } = props
      const [pending, setPending] = React.useState([])
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const seenNoticeRef = React.useRef('')
      const mountedRef = React.useRef(false)
      const noticeTimerRef = React.useRef(null)

      React.useEffect(() => {
        mountedRef.current = true
        let stopped = false
        const poll = async () => {
          try {
            const payload = await apiGet('/landrop/state')
            if (stopped || !mountedRef.current) return
            const next = payload?.state
            if (next === null || typeof next !== 'object') return
            setPending(Array.isArray(next.pending) ? next.pending : [])
            const last = next.lastNotice
            if (last && typeof last.id === 'string' && last.id !== seenNoticeRef.current) {
              seenNoticeRef.current = last.id
              const message = t(last.kind === 'auto' ? 'landropAutoNotice' : 'landropManualNotice', {
                name: last.senderName ?? '',
                count: last.machineCount ?? 0,
              })
              setNotice(message)
              if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current)
              noticeTimerRef.current = setTimeout(() => {
                if (mountedRef.current) setNotice(null)
              }, 6000)
            }
          } catch {
            /* 轮询失败保持现状 */
          }
        }
        poll()
        const timer = setInterval(poll, 1800)
        return () => {
          stopped = true
          mountedRef.current = false
          clearInterval(timer)
          if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      const respond = async (requestId, action) => {
        if (busy === true) return
        setBusy(true)
        setError('')
        try {
          const payload = await apiPost('/landrop/respond', { requestId, action })
          if (payload?.state && mountedRef.current) {
            const next = payload.state
            setPending(Array.isArray(next.pending) ? next.pending : [])
          }
          if (mountedRef.current) setBusy(false)
        } catch (cause) {
          if (mountedRef.current) {
            setError(`${t('landropActionFailed')}：${String(cause?.message ?? cause)}`)
            setBusy(false)
          }
        }
      }

      const offer = pending.length > 0 ? pending[0] : null
      const children = []
      if (notice !== null) {
        children.push(h('div', { key: 'notice', className: 'mc-landrop-toast', role: 'status', children: notice }))
      }
      if (offer !== null) {
        const sender = offer.sender ?? {}
        const preview = offer.preview ?? {}
        const machines = Array.isArray(preview.machines) ? preview.machines : []
        const merges = Array.isArray(preview.mergeMatches) ? preview.mergeMatches : []
        const conflicts = Array.isArray(preview.nameConflicts) ? preview.nameConflicts : []
        children.push(h('div', { key: 'dialog-overlay', className: 'mc-modal-overlay mc-landrop-incoming-overlay' }, [
          h('div', { key: 'dialog', className: 'mc-modal mc-landrop-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('landropIncomingTitle') }, [
            h('div', { key: 'head', className: 'mc-modal-head' }, [
              h('h3', { key: 'title', children: t('landropIncomingTitle') }),
            ]),
            h('div', { key: 'body', className: 'mc-modal-body' }, [
              h('div', { key: 'from', className: 'mc-landrop-label', children: t('landropIncomingFrom', {
                name: sender.name || t('noName'),
                hostname: sender.hostname || t('noHostname'),
                address: sender.address ?? '',
              }) }),
              h('div', { key: 'fp', className: 'mc-hint', children: t('landropIncomingFingerprint', { fp: sender.shortFingerprint ?? '' }) }),
              h('div', { key: 'machines-label', className: 'mc-hint', children: t('landropIncomingMachines', { count: preview.machineCount ?? machines.length }) }),
              h('div', { key: 'machines', className: 'mc-landrop-list' }, machines.map(machine => {
                const matched = merges.some(item => (machine.hostname && item.hostname === machine.hostname) || item.imported === machine.name)
                return h('div', { key: `${machine.name}-${machine.hostname}`, className: 'mc-landrop-item' }, [
                  h('span', { key: 'text', className: 'mc-landrop-item-text' }, [
                    h('span', { key: 'name', children: `${machine.name}${machine.hostname ? ` · ${machine.hostname}` : ''}` }),
                    h('span', { key: 'action', className: 'mc-landrop-item-meta', children: matched ? t('landropIncomingMachineUpdate') : t('landropIncomingMachineNew') }),
                  ]),
                ])
              })),
              conflicts.length === 0 ? null : h('div', { key: 'conflicts', className: 'mc-status error', role: 'alert', children: t('landropIncomingConflicts', { list: conflicts.map(item => `${item.imported} / ${item.existingHostname}`).join('、') }) }),
              h('div', { key: 'hint', className: 'mc-hint', children: t('landropIncomingHint') }),
              error === '' ? null : h('div', { key: 'error', className: 'mc-status error', role: 'alert', children: error }),
            ]),
            h('div', { key: 'foot', className: 'mc-modal-foot' }, [
              h('button', {
                key: 'block',
                type: 'button',
                className: 'mc-btn danger',
                disabled: busy === true,
                onClick: () => { respond(offer.requestId, 'block').catch(() => {}) },
                children: t('landropRejectBlock'),
              }),
              h('button', {
                key: 'reject',
                type: 'button',
                className: 'mc-btn',
                disabled: busy === true,
                onClick: () => { respond(offer.requestId, 'reject').catch(() => {}) },
                children: t('landropReject'),
              }),
              h('button', {
                key: 'accept-trust',
                type: 'button',
                className: 'mc-btn accent',
                disabled: busy === true || conflicts.length > 0,
                onClick: () => { respond(offer.requestId, 'acceptTrust').catch(() => {}) },
                children: t('landropAcceptTrust'),
              }),
              h('button', {
                key: 'accept',
                type: 'button',
                className: 'mc-btn primary',
                disabled: busy === true || conflicts.length > 0,
                onClick: () => { respond(offer.requestId, 'accept').catch(() => {}) },
                children: t('landropAcceptMerge'),
              }),
            ]),
          ]),
        ]))
      }
      if (children.length === 0) return null
      const content = h(React.Fragment, null, [h('style', { key: 'style', children: STYLE }), ...children])
      if (createPortal !== null && typeof document !== 'undefined' && document.body) return createPortal(content, document.body)
      return content
    }

    function RemoteConnectionModal({ form, t, busy, onChange, onSubmit, onCancel }) {
      const title = form.mode === 'update' ? t('remoteUpdateTitle') : t('remoteInitTitle')
      const [keyPathBusy, setKeyPathBusy] = React.useState(false)
      const [keyPathError, setKeyPathError] = React.useState('')
      const authOptions = [
        { value: 'keyFile', label: t('remoteAuthKeyFile') },
        { value: 'agent', label: t('remoteAuthAgent') },
        { value: 'password', label: t('remoteAuthPassword') },
      ]
      const set = (key, value) => onChange(key, value)
      const keys = Array.isArray(form.keys) ? form.keys : []
      const selectedKey = keys.find(key => key.name === form.keyName)
      const customKeyPath = typeof form.keyPath === 'string' ? form.keyPath.trim() : ''
      const chooseKeyFile = async () => {
        if (busy === true || keyPathBusy === true) return
        setKeyPathBusy(true)
        setKeyPathError('')
        try {
          const payload = await apiPost('/local/key-pick', {})
          if (payload?.cancelled !== true && typeof payload?.path === 'string' && payload.path.length > 0) {
            set('keyPath', payload.path)
          }
        } catch (cause) {
          setKeyPathError(`${t('keyPickBrowseFailed')}：${String(cause?.message ?? cause)}`)
        } finally {
          setKeyPathBusy(false)
        }
      }
      return h('div', { className: 'mc-modal-overlay' }, [
        h('div', { key: 'dialog', className: 'mc-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, [
          h('div', { key: 'head', className: 'mc-modal-head' }, [
            h('h3', { key: 'title', children: title }),
          ]),
          h('div', { key: 'body', className: 'mc-modal-body' }, [
            h('div', { key: 'hint', className: 'mc-hint', children: t('remoteCredentialHint') }),
            h('div', { key: 'grid', className: 'mc-grid' }, [
              h(Field, { key: 'method', label: t('remoteMethod') },
                h(SelectInput, {
                  value: form.method,
                  options: [{ value: 'ssh', label: t('remoteMethodSsh') }],
                  ariaLabel: t('remoteMethod'),
                  disabled: true,
                  onChange: () => {},
                })),
              h(Field, { key: 'host', label: t('remoteHost') },
                h(TextInput, {
                  value: form.host,
                  placeholder: t('remoteHostPh'),
                  ariaLabel: t('remoteHost'),
                  disabled: busy,
                  onChange: value => set('host', value),
                })),
              h(Field, { key: 'port', label: t('remotePort') },
                h(TextInput, {
                  value: form.port,
                  placeholder: '22',
                  ariaLabel: t('remotePort'),
                  disabled: busy,
                  onChange: value => set('port', value),
                })),
              h(Field, { key: 'user', label: t('remoteUser') },
                h(TextInput, {
                  value: form.user,
                  placeholder: t('remoteUser'),
                  ariaLabel: t('remoteUser'),
                  disabled: busy,
                  onChange: value => set('user', value),
                })),
              h(Field, { key: 'authType', label: t('remoteAuthType') },
                h(SelectInput, {
                  value: form.authType,
                  options: authOptions,
                  ariaLabel: t('remoteAuthType'),
                  disabled: busy,
                  onChange: value => set('authType', value),
                })),
              form.authType === 'keyFile'
                ? [
                    keys.length > 0
                      ? h(Field, { key: 'keyName', label: t('remoteKeySelect'), wide: true },
                          h(SelectInput, {
                            value: form.keyName,
                            options: keys.map(key => ({
                              value: key.name,
                              label: `${key.path ?? key.name}${key.encrypted === true ? t('remoteKeyEncryptedSuffix') : ''}`,
                            })),
                            ariaLabel: t('remoteKeySelect'),
                            disabled: busy || keyPathBusy,
                            onChange: value => {
                              set('keyName', value)
                              if (customKeyPath.length > 0) set('keyPath', '')
                            },
                          }))
                      : h(Field, { key: 'no-keys', label: t('remoteKeySelect'), wide: true },
                          h('div', { className: 'mc-hint', children: t('remoteNoLocalKeys') })),
                    selectedKey?.encrypted === true && customKeyPath.length === 0
                      ? h('div', { key: 'encrypted-hint', className: 'mc-status warn', children: t('remoteKeyEncryptedHint') })
                      : null,
                    h(Field, { key: 'keyPath', label: t('remoteKeyCustom'), wide: true },
                      h('div', { key: 'row', className: 'mc-input-action-wrap' }, [
                        h(TextInput, {
                          key: 'input',
                          value: form.keyPath ?? '',
                          placeholder: t('fieldKeyPathPh'),
                          ariaLabel: t('remoteKeyCustom'),
                          disabled: busy || keyPathBusy,
                          onChange: value => set('keyPath', value),
                        }),
                        h('button', {
                          key: 'action',
                          type: 'button',
                          className: 'mc-input-inline-btn',
                          disabled: busy || keyPathBusy,
                          onClick: () => { chooseKeyFile().catch(() => {}) },
                          children: t('remoteKeyChooseFile'),
                        }),
                      ])),
                    keyPathError === ''
                      ? null
                      : h('div', { key: 'key-path-error', className: 'mc-status error', role: 'alert', children: keyPathError }),
                  ]
                : null,
              form.authType === 'password'
                ? h(Field, { key: 'password', label: t('remotePassword'), wide: true },
                    h(SecretInput, {
                      value: form.secret,
                      t,
                      autoFocus: true,
                      autoComplete: 'new-password',
                      placeholder: t('remotePassword'),
                      ariaLabel: t('remotePassword'),
                      disabled: busy,
                      onChange: value => set('secret', value),
                    }))
                : null,
              form.authType === 'agent'
                ? h(Field, { key: 'alias', label: t('remoteAlias'), hint: t('remoteAliasHint'), wide: true },
                    h(TextInput, {
                      value: form.alias,
                      placeholder: t('remoteAlias'),
                      ariaLabel: t('remoteAlias'),
                      disabled: busy,
                      onChange: value => set('alias', value),
                    }))
                : null,
            ]),
            h('div', { key: 'windows-hint', className: 'mc-hint', children: t('remoteWindowsHint') }),
            form.error !== null && form.error !== undefined && form.error !== ''
              ? h('div', { key: 'error', className: 'mc-status error', role: 'alert', children: form.error })
              : null,
          ]),
          h('div', { key: 'foot', className: 'mc-modal-foot' }, [
            h('button', {
              key: 'cancel',
              type: 'button',
              className: 'mc-btn',
              disabled: busy,
              onClick: onCancel,
              children: [h(ActionIcon, { key: 'icon', name: 'cancel' }), h('span', { key: 'label', children: t('cancel') })],
            }),
            h('button', {
              key: 'start',
              type: 'button',
              className: 'mc-btn primary',
              disabled: busy,
              onClick: onSubmit,
              children: busy
                ? (form.mode === 'update' ? t('updateRemoteBusy') : t('initRemoteBusy'))
                : t('remoteStart'),
            }),
          ]),
        ]),
      ])
    }

    // ───────────────────────────── panel ─────────────────────────────

    const STYLE = `
      .mc-panel, .mc-settings-host { --mc-font-base: var(--dsw-font-markdown-base-font-size, var(--dsh-content-font-size, 14px)); --mc-font-title: calc(var(--mc-font-base) + 4px); --mc-font-subtitle: calc(var(--mc-font-base) + 2px); --mc-font-heading: calc(var(--mc-font-base) + 1px); --mc-font-small: calc(var(--mc-font-base) - 1px); --mc-font-tiny: calc(var(--mc-font-base) - 2px); color: var(--dsw-alias-label-primary); font-size: var(--mc-font-base); }
      .mc-panel { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; }
      .mc-settings-host { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
      .mc-settings-hostbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); }
      .mc-settings-hostbar .mc-hint { flex: 1 1 260px; min-width: 0; }
      .mc-head { display: flex; align-items: baseline; gap: 10px; padding: 14px 18px 6px; flex-wrap: wrap; }
      .mc-head h2 { margin: 0; font-size: var(--mc-font-title); font-weight: 600; }
      .mc-head span { font-size: var(--mc-font-small); color: var(--dsw-alias-label-secondary); }
      .mc-status { margin: 0 18px 8px; padding: 6px 10px; border-radius: 8px; font-size: var(--mc-font-small); line-height: 1.45; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
      .mc-status.warn { color: var(--dsw-alias-state-warn-primary); }
      .mc-status.error { color: var(--dsw-alias-state-error-primary); }
      .mc-status.ok { color: var(--dsw-alias-state-success-primary); }
      .mc-current-status { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .mc-windows-aux-btn { padding: 2px 8px; gap: 5px; font-size: var(--mc-font-tiny); line-height: 1.5; color: var(--dsw-alias-brand-primary); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, var(--dsw-alias-border-l2)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, var(--dsw-alias-bg-layer-2)); }
      .mc-windows-aux-btn:hover { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, var(--dsw-alias-bg-layer-2)); }
      .mc-windows-logo { flex: none; display: block; }
      .mc-body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(190px, 260px) minmax(0, 1fr); gap: 14px; padding: 0 18px 14px; }
      .mc-list-pane { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 8px; overflow: auto; display: flex; flex-direction: column; gap: 6px; min-height: 0; }
      .mc-list-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 2px 2px 4px; font-size: var(--mc-font-small); color: var(--dsw-alias-label-secondary); }
      .mc-list-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .mc-list-actions .mc-btn { padding: 4px 8px; font-size: var(--mc-font-tiny); }
      .mc-machine-row { text-align: left; display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; border-radius: 8px; border: 1px solid transparent; background: transparent; color: inherit; font: inherit; cursor: pointer; }
      .mc-machine-row:hover { background: var(--dsw-alias-bg-layer-2); }
      .mc-machine-row.selected { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l2); }
      .mc-new-placeholder { border-style: dashed; border-color: var(--dsw-alias-brand-primary); }
      .mc-machine-name { display: flex; align-items: center; gap: 6px; font-size: var(--mc-font-base); font-weight: 600; min-width: 0; }
      .mc-machine-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .mc-machine-host { font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .mc-tree-item { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .mc-tree-item.mc-tree-itemDragging { position: relative; z-index: 3; opacity: 1; cursor: grabbing; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); box-shadow: 0 0 0 1px var(--dsw-alias-border-l3), 0 10px 26px rgba(0, 0, 0, .32); }
      .mc-tree-itemDragging .mc-drag-grip { cursor: grabbing; }
      .mc-tree-itemShift { transition: transform 180ms cubic-bezier(.2, 0, 0, 1); }
      .mc-tree-itemSettle { transition: transform 160ms cubic-bezier(.2, 0, 0, 1); }
      .mc-drag-grip { align-self: center; width: 18px; height: 24px; flex: none; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--dsw-alias-label-secondary); opacity: .5; cursor: grab; touch-action: none; }
      .mc-drag-grip:hover { opacity: 1; background: var(--dsw-alias-border-l1); color: var(--dsw-alias-label-primary); }
      .mc-drag-grip:active { cursor: grabbing; }
      .mc-tree-row { display: flex; align-items: stretch; gap: 2px; min-width: 0; }
      .mc-tree-toggle { border: none; background: none; color: var(--dsw-alias-label-secondary); cursor: pointer; font: inherit; font-size: var(--mc-font-tiny); width: 18px; flex: none; padding: 0; border-radius: 6px; }
      .mc-tree-toggle:hover { background: var(--dsw-alias-bg-layer-2); }
      .mc-tree-row .mc-machine-row { flex: 1; min-width: 0; }
      .mc-service-children { display: flex; flex-direction: column; gap: 1px; margin: 0 0 4px 18px; padding-left: 8px; border-left: 1px solid var(--dsw-alias-border-l1); }
      .mc-service-child { text-align: left; display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 4px 8px; border-radius: 6px; border: none; background: transparent; color: inherit; font: inherit; font-size: var(--mc-font-small); cursor: pointer; min-width: 0; }
      .mc-service-child:hover { background: var(--dsw-alias-bg-layer-2); }
      .mc-service-child.selected { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); }
      .mc-service-child-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
      .mc-service-child-port { flex: none; font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); }
      .mc-service-empty-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 3px 4px 3px 8px; }
      .mc-service-child-empty { font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); padding: 3px 8px; }
      .mc-service-empty-row .mc-service-child-empty { padding: 0; }
      .mc-service-links { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
      .mc-service-links .mc-service-link { display: inline-flex; align-items: center; padding: 5px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: inherit; font-size: var(--mc-font-small); cursor: pointer; }
      .mc-service-links .mc-service-link:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); border-color: var(--dsw-alias-brand-primary); }
      .mc-badge { flex: none; font-size: var(--mc-font-tiny); font-weight: 500; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-brand-primary); }
      .mc-data-file { margin-top: auto; padding: 6px 2px 2px; font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .mc-empty-list { font-size: var(--mc-font-small); color: var(--dsw-alias-label-secondary); padding: 10px 4px; }
      .mc-editor-pane { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; min-height: 0; overflow: auto; padding: 0; background: var(--dsw-alias-bg-layer-1); }
      .mc-editor { padding: 0 16px 18px; }
      .mc-editor-head { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 8px; margin: 0 -16px 12px; padding: 12px 16px 10px; background: var(--dsw-alias-bg-layer-1); border-bottom: 1px solid var(--dsw-alias-border-l2); box-shadow: 0 1px 0 var(--dsw-alias-border-l1); border-radius: 10px 10px 0 0; flex-wrap: wrap; }
      .mc-editor-head-stacked { flex-direction: column; align-items: stretch; flex-wrap: nowrap; gap: 8px; }
      .mc-editor-title-row { display: flex; align-items: center; gap: 8px; }
      .mc-editor-title-row .mc-editor-title { flex: 1; }
      .mc-editor-button-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .mc-editor-button-row .mc-editor-actions { margin-left: auto; }
      .mc-editor-title { flex: 1; min-width: 80px; font-size: var(--mc-font-subtitle); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .mc-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
      .mc-bottom-actions { margin-top: 6px; justify-content: flex-end; }
      .mc-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: inherit; padding: 5px 10px; cursor: pointer; font: inherit; font-size: var(--mc-font-small); white-space: nowrap; }
      .mc-action-icon { flex: none; display: block; }
      .mc-btn.primary { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
      .mc-btn.accent { border-color: var(--dsw-alias-button-primary-fill); background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
      .mc-btn.accent:hover { border-color: var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill)); background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill)); }
      .mc-btn.mc-tree-add { padding: 3px 8px; font-size: var(--mc-font-tiny); }
      .mc-btn.danger { color: var(--dsw-alias-state-error-primary); }
      .mc-btn:disabled { opacity: .5; cursor: default; }
      .mc-link-btn { border: none; background: none; padding: 0; color: var(--dsw-alias-brand-primary); font: inherit; font-size: var(--mc-font-small); cursor: pointer; }
      .mc-link-btn:disabled { opacity: .5; cursor: default; }
      .mc-btn:focus-visible, .mc-link-btn:focus-visible, .mc-add-row:focus-visible, .mc-machine-row:focus-visible, .mc-tree-toggle:focus-visible, .mc-drag-grip:focus-visible, .mc-service-child:focus-visible, .mc-tree-add:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
      .mc-section { margin: 0 0 14px; padding: 0 0 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .mc-section:last-of-type { border-bottom: none; }
      .mc-section h3 { margin: 0 0 8px; font-size: var(--mc-font-heading); font-weight: 600; color: var(--dsw-alias-label-secondary); }
      .mc-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px 12px; }
      .mc-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); }
      .mc-field:focus-within { border-color: var(--dsw-alias-brand-primary); }
      .mc-field.wide { grid-column: 1 / -1; }
      .mc-field-label { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .mc-field label { font-size: var(--mc-font-base); font-weight: 500; color: var(--dsw-alias-label-secondary); }
      .mc-field-right { font-size: var(--mc-font-tiny); }
      .mc-hint { font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); line-height: 1.4; }
      .mc-auth-warning { display: flex; width: fit-content; align-items: center; gap: 4px; margin-top: 4px; padding: 3px 8px; border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 6px; background: var(--dsw-alias-bg-layer-1); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-state-error-primary); font-size: var(--mc-font-base); font-weight: 700; line-height: 1.45; }
      .mc-auth-warning::before { content: '⚠'; font-weight: 400; }
      .mc-input { width: 100%; box-sizing: border-box; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); padding: 6px 8px; font: inherit; font-size: var(--mc-font-base); }
      .mc-input:focus { border-color: var(--dsw-alias-brand-primary); outline: none; }
      .mc-input:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
      textarea.mc-input { resize: vertical; min-height: 64px; line-height: 1.5; }
      .mc-list-editor { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
      .mc-list-scroll { overflow-x: auto; padding-bottom: 2px; }
      .mc-list-rows { display: flex; flex-direction: column; gap: 6px; }
      .mc-list-header, .mc-list-row { display: grid; gap: 6px; align-items: center; }
      .mc-list-header span { font-size: var(--mc-font-base); color: var(--dsw-alias-label-secondary); padding-left: 2px; }
      .mc-empty-row { font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); padding: 2px 2px 4px; }
      .mc-add-row { align-self: flex-start; font: inherit; font-size: var(--mc-font-small); color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-brand-primary); border-radius: 8px; cursor: pointer; padding: 4px 10px; }
      .mc-add-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .mc-custom { display: flex; flex-direction: column; gap: 8px; }
      .mc-custom-row { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
      .mc-custom-head { display: flex; gap: 6px; align-items: center; }
      .mc-custom-head .mc-input { flex: 1; }
      .mc-auth-lines { display: flex; flex-direction: column; gap: 2px; margin-top: 4px; }
      .mc-auth-line { font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .mc-auth-actions { display: inline-flex; align-items: center; gap: 8px; }
      .mc-auth-line.ok { color: var(--dsw-alias-state-success-primary); }
      .mc-auth-line.miss { color: var(--dsw-alias-state-warn-primary); }
      .mc-credential-edit { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 2px; }
      .mc-credential-edit .mc-input { flex: 1; min-width: 180px; width: auto; }
      .mc-link-btn.danger { color: var(--dsw-alias-state-error-primary); }
      .mc-empty-state { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--dsw-alias-label-secondary); font-size: var(--mc-font-small); text-align: center; padding: 24px; }
      .mc-empty-state strong { color: var(--dsw-alias-label-primary); font-size: var(--mc-font-heading); }
      .mc-empty-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
      .mc-head-actions { margin-left: auto; margin-right: 17px; display: flex; gap: 6px; align-items: center; }
      .mc-settings-wrap { flex: 1; min-height: 0; overflow: auto; padding: 0 18px 18px; }
      .mc-settings { display: flex; flex-direction: column; gap: 16px; width: 100%; max-width: none; margin: 0; padding: 16px 18px 22px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); box-sizing: border-box; }
      .mc-settings-heading { margin: 2px 0 0; font-size: var(--mc-font-title); font-weight: 600; }
      .mc-settings-section { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
      .mc-settings-section h3 { margin: 0; font-size: var(--mc-font-heading); font-weight: 600; }
      .mc-settings-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .mc-settings-status { font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); }
      .mc-settings-status.ok { color: var(--dsw-alias-state-success-primary); }
      .mc-settings-status.error { color: var(--dsw-alias-state-error-primary); }
      .mc-settings-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
      .mc-field-def { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
      .mc-field-def-head { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
      .mc-field-def-head .mc-input { flex: 1; min-width: 120px; }
      .mc-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--mc-font-tiny); }
      .mc-settings-tabs { display: flex; gap: 4px; padding: 4px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); flex-wrap: nowrap; overflow-x: auto; }
      .mc-settings-tab { flex: 1 1 0; min-width: max-content; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 8px; padding: 7px 10px; font: inherit; font-size: var(--mc-font-small); cursor: pointer; }
      .mc-settings-tab:hover { color: var(--dsw-alias-label-primary); }
      .mc-settings-tab.active { background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary); font-weight: 600; }
      .mc-settings-tab:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
      .mc-settings-page { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
      .mc-prompt-workspace { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
      .mc-prompt-header { display: flex; flex-direction: column; gap: 4px; }
      .mc-prompt-header h3 { margin: 0; font-size: var(--mc-font-heading); font-weight: 600; }
      .mc-prompt-modes { display: flex; gap: 6px; flex-wrap: wrap; }
      .mc-prompt-mode-btn { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); border-radius: 999px; padding: 5px 12px; font: inherit; font-size: var(--mc-font-small); cursor: pointer; }
      .mc-prompt-mode-btn:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
      .mc-prompt-mode-btn.active { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-2)); font-weight: 600; }
      .mc-prompt-mode-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
      .mc-prompt-compose-note { font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); line-height: 1.45; }
      .mc-prompt-chip-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
      .mc-prompt-chip { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); border-radius: 999px; padding: 3px 9px; font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-primary); }
      .mc-prompt-chip.scope-all { border-color: var(--dsw-alias-brand-primary); }
      .mc-prompt-chip.scope-action { border-color: var(--dsw-alias-state-success-primary); }
      .mc-prompt-chip.scope-source { border-color: var(--dsw-alias-state-warn-primary); }
      .mc-prompt-chip.scope-runtime { border-style: dashed; }
      .mc-prompt-chip-num { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); }
      .mc-prompt-chip-scope { color: var(--dsw-alias-label-secondary); }
      .mc-prompt-chip-arrow { color: var(--dsw-alias-label-secondary); font-size: var(--mc-font-tiny); }
      .mc-prompt-card, .mc-prompt-segment { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
      .mc-prompt-card-head, .mc-prompt-segment-head { display: flex; align-items: center; gap: 8px; padding: 8px 12px; background: var(--dsw-alias-bg-layer-2); border-bottom: 1px solid var(--dsw-alias-border-l1); flex-wrap: wrap; }
      .mc-prompt-segment-head { border-left: 3px solid var(--dsw-alias-border-l2); }
      .mc-prompt-segment.scope-all .mc-prompt-segment-head { border-left-color: var(--dsw-alias-brand-primary); }
      .mc-prompt-segment.scope-action .mc-prompt-segment-head { border-left-color: var(--dsw-alias-state-success-primary); }
      .mc-prompt-segment.scope-source .mc-prompt-segment-head { border-left-color: var(--dsw-alias-state-warn-primary); }
      .mc-prompt-segment.scope-runtime .mc-prompt-segment-head { border-left-color: var(--dsw-alias-label-tertiary); }
      .mc-prompt-segment-index { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); }
      .mc-prompt-segment-title { font-size: var(--mc-font-small); font-weight: 600; }
      .mc-prompt-scope-badge { margin-left: auto; font-size: var(--mc-font-tiny); border-radius: 999px; padding: 1px 8px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
      .mc-prompt-scope-badge.scope-all { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
      .mc-prompt-scope-badge.scope-action { border-color: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-state-success-primary); }
      .mc-prompt-scope-badge.scope-source { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-primary); }
      .mc-prompt-scope-badge.scope-runtime { border-style: dashed; }
      .mc-prompt-segment-text { margin: 0; padding: 12px 14px; white-space: pre-wrap; overflow-wrap: anywhere; font-family: inherit; font-size: var(--mc-font-small); line-height: 1.65; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); }
      .mc-prompt-policy-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .mc-prompt-policy-head h3 { margin: 0; }
      .mc-modal-overlay { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, .45)); }
      .mc-modal-overlay.mc-landrop-incoming-overlay { z-index: 1300; }
      .mc-modal { width: min(560px, 100%); max-height: calc(100vh - 32px); overflow: auto; display: flex; flex-direction: column; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px; box-shadow: 0 18px 48px rgba(0, 0, 0, .35); }
      .mc-modal-head { padding: 14px 16px 8px; display: flex; align-items: center; gap: 8px; }
      .mc-modal-head h3 { margin: 0; font-size: var(--mc-font-subtitle); font-weight: 600; }
      .mc-modal-body { padding: 4px 16px 12px; display: flex; flex-direction: column; gap: 10px; }
      .mc-modal-body .mc-field { background: var(--dsw-alias-bg-layer-2); }
      .mc-modal-foot { padding: 10px 16px 14px; display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; border-top: 1px solid var(--dsw-alias-border-l1); }
      .mc-windows-aux-modal { width: min(640px, 100%); }
      .mc-windows-aux-logo { display: inline-flex; align-items: center; color: var(--dsw-alias-brand-primary); }
      .mc-aux-item { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); padding: 12px; display: flex; flex-direction: column; gap: 10px; }
      .mc-aux-item .mc-status { margin: 0; display: flex; align-items: center; gap: 6px; }
      .mc-aux-item-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .mc-aux-item-info { display: flex; flex-direction: column; gap: 4px; flex: 1 1 220px; min-width: 0; }
      .mc-aux-item-title { font-size: var(--mc-font-base); font-weight: 600; }
      .mc-aux-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-label-secondary); flex: none; }
      .mc-aux-dot.on { background: var(--dsw-alias-state-success-primary); }
      .mc-aux-dot.warn { background: var(--dsw-alias-state-warn-primary); }
      .mc-aux-guide { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); padding: 12px; display: flex; flex-direction: column; gap: 8px; }
      .mc-aux-guide-title { font-size: var(--mc-font-heading); font-weight: 600; }
      .mc-aux-guide-subtitle { margin-top: 2px; font-size: var(--mc-font-small); font-weight: 600; }
      .mc-aux-command { display: block; padding: 7px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--mc-font-small); line-height: 1.5; overflow-wrap: anywhere; user-select: all; }
      .mc-aux-guide-item { display: flex; flex-direction: column; gap: 2px; }
      .mc-aux-guide-label { font-size: var(--mc-font-small); font-weight: 600; }
      .mc-aux-guide .mc-hint { line-height: 1.55; }
      .mc-aux-guide-note { margin-top: 2px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1); font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); line-height: 1.55; }
      /* 设置页纵向节奏：4px 基准，主间距 8/12/16/20；比主页面松一档，便于长文阅读 */
      .mc-settings { gap: 20px; padding: 20px 22px 26px; }
      .mc-settings-page { gap: 18px; }
      .mc-settings-heading { margin: 2px 0 2px; }
      .mc-settings-tabs { padding: 5px; gap: 6px; }
      .mc-settings-tab { padding: 9px 10px; font-size: var(--mc-font-base); }
      .mc-settings-section { padding: 18px 20px; gap: 14px; }
      .mc-settings-section h3 { margin: 0; }
      .mc-settings .mc-grid { gap: 14px; }
      .mc-settings .mc-field { padding: 11px 13px; gap: 7px; }
      .mc-settings .mc-field-label { gap: 10px; }
      .mc-settings .mc-field label { line-height: 1.45; }
      .mc-settings .mc-input { padding: 8px 10px; line-height: 1.55; }
      .mc-settings .mc-hint { line-height: 1.65; }
      .mc-settings textarea.mc-input { line-height: 1.75; min-height: 96px; padding: 10px 12px; }
      .mc-settings-row { gap: 14px; }
      .mc-settings-actions { gap: 10px; row-gap: 8px; }
      .mc-settings-status { font-size: var(--mc-font-tiny); line-height: 1.5; }
      .mc-settings .mc-field-def { padding: 14px; gap: 10px; }
      .mc-settings .mc-field-def-head { gap: 8px; }
      .mc-settings .mc-add-row { margin-top: 4px; }

      /* Prompt tab: 更松的阅读节奏 */
      .mc-prompt-workspace { gap: 18px; }
      .mc-prompt-header { gap: 6px; }
      .mc-prompt-modes { gap: 8px; }
      .mc-prompt-mode-btn { padding: 7px 16px; font-size: var(--mc-font-base); }
      .mc-prompt-compose-note { line-height: 1.65; }
      .mc-prompt-chip-row { gap: 8px; }
      .mc-prompt-chip { padding: 5px 11px; }
      .mc-prompt-card-head, .mc-prompt-segment-head { padding: 11px 16px; gap: 10px; }
      .mc-prompt-segment-text { padding: 16px 20px; font-size: var(--mc-font-base); line-height: 1.85; letter-spacing: 0.01em; }
      .mc-prompt-card-head .mc-prompt-segment-title,
      .mc-prompt-segment-head .mc-prompt-segment-title { font-size: var(--mc-font-base); }
      .mc-prompt-policy-head { gap: 10px; }
      .mc-prompt-scope-badge { padding: 2px 10px; line-height: 1.5; }
      .mc-prompt-chip-scope { line-height: 1.4; }

      .mc-input-invalid { border-color: var(--dsw-alias-state-error-primary) !important; box-shadow: 0 0 0 1px color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); }
      .mc-list-top-actions { display: flex; flex-direction: column; gap: 8px; padding: 2px 2px 6px; }
      .mc-list-action-row { display: flex; gap: 8px; }
      .mc-list-action-row .mc-btn { flex: 1 1 0; min-width: 0; justify-content: center; padding: 6px 8px; white-space: nowrap; }
      .mc-credential-fab { position: absolute; right: 22px; bottom: 18px; z-index: 30; display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; border-radius: 999px; border: 1px solid var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-state-error-primary); font: inherit; font-size: var(--mc-font-small); font-weight: 600; cursor: pointer; box-shadow: 0 8px 22px rgba(0, 0, 0, .28); }
      .mc-credential-fab:hover { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 26%, var(--dsw-alias-bg-layer-1)); }
      .mc-missing-modal { width: min(560px, 100%); }
      .mc-missing-row { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
      .mc-missing-ref-line { display: flex; align-items: center; gap: 8px; }
      .mc-missing-warn { color: var(--dsw-alias-state-error-primary); }
      .mc-missing-ref { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--mc-font-small); color: var(--dsw-alias-state-error-primary); }
      .mc-key-custom { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .mc-key-custom .mc-input { flex: 1 1 200px; min-width: 160px; }
      .mc-landrop-modal { width: min(94vw, 760px); max-width: 760px; }
      .mc-landrop-section { display: flex; flex-direction: column; gap: 6px; padding: 10px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .mc-landrop-section:first-child { border-top: 0; padding-top: 0; }
      .mc-landrop-row-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .mc-landrop-label { font-size: var(--mc-font-heading); font-weight: 600; color: var(--dsw-alias-label-primary); }
      .mc-landrop-list { display: flex; flex-direction: column; gap: 6px; max-height: 190px; overflow: auto; padding: 2px; }
      .mc-landrop-item { display: flex; align-items: flex-start; gap: 8px; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); font-size: var(--mc-font-small); }
      .mc-landrop-item input[type="checkbox"] { margin-top: 3px; flex: none; }
      .mc-landrop-item-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
      .mc-landrop-item-meta { color: var(--dsw-alias-label-secondary); font-size: var(--mc-font-tiny); }
      .mc-landrop-inline-list { display: flex; flex-direction: column; gap: 4px; }
      .mc-landrop-inline-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: var(--mc-font-small); }
      .mc-landrop-manual { display: flex; align-items: center; gap: 8px; }
      .mc-landrop-manual .mc-input { flex: 1 1 180px; min-width: 0; }
      .mc-landrop-status { font-size: var(--mc-font-small); }
      .mc-landrop-status.accepted { color: var(--dsw-alias-state-success-primary); }
      .mc-landrop-status.failed, .mc-landrop-status.rejected, .mc-landrop-status.blocked, .mc-landrop-status.timeout, .mc-landrop-status.invalid, .mc-landrop-status.duplicate { color: var(--dsw-alias-state-error-primary); }
      .mc-landrop-status.waiting, .mc-landrop-status.pending { color: var(--dsw-alias-state-warn-primary); }
      .mc-landrop-toast { position: fixed; right: 22px; bottom: 22px; z-index: 1200; max-width: 360px; padding: 10px 14px; border-radius: 10px; border: 1px solid var(--dsw-alias-state-success-primary); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: var(--mc-font-small); box-shadow: 0 10px 28px rgba(0, 0, 0, .3); }
      .mc-landrop-dot { display: inline-block; width: 8px; height: 8px; flex: none; border-radius: 50%; margin-left: 2px; }
      .mc-landrop-dot.on { background: #3fb950; box-shadow: 0 0 0 2px color-mix(in srgb, #3fb950 25%, transparent); }
      .mc-landrop-dot.off { background: var(--dsw-alias-state-error-primary, #e5534b); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5534b) 22%, transparent); }
      .mc-switch { display: inline-flex; align-items: center; gap: 10px; padding: 2px 0; border: 0; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: var(--mc-font-small); cursor: pointer; text-align: left; }
      .mc-switch:disabled { opacity: .55; cursor: default; }
      .mc-switch-track { position: relative; flex: none; width: 38px; height: 22px; border-radius: 999px; background: var(--dsw-alias-border-l2, rgba(128, 128, 128, .35)); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2, rgba(128, 128, 128, .35)); transition: background .15s ease; }
      .mc-switch.on .mc-switch-track { background: #3fb950; box-shadow: inset 0 0 0 1px color-mix(in srgb, #3fb950 65%, transparent); }
      .mc-switch-thumb { position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, .35); transition: transform .15s ease; }
      .mc-switch.on .mc-switch-thumb { transform: translateX(16px); }
      .mc-switch-label { color: var(--dsw-alias-label-primary); }
      .mc-landrop-job-row { display: flex; flex-direction: column; gap: 2px; padding: 4px 0; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .mc-landrop-job-row:last-child { border-bottom: 0; }
      .mc-landrop-job-msg { font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
      .mc-missing-edit { display: flex; gap: 8px; align-items: center; }
      .mc-missing-edit .mc-secret-wrap { flex: 1; min-width: 0; }
      .mc-missing-edit .mc-input { flex: 1; min-width: 0; }
      .mc-import-modal { width: min(760px, 100%); }
      .mc-import-meta { display: flex; flex-direction: column; gap: 2px; }
      .mc-import-local { padding: 8px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); font-size: var(--mc-font-small); line-height: 1.55; }
      .mc-import-local.ok { border-color: var(--dsw-alias-state-success-primary); }
      .mc-import-local.warn { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-primary); }
      .mc-import-block { display: flex; flex-direction: column; gap: 8px; }
      .mc-import-label { font-size: var(--mc-font-small); font-weight: 600; }
      .mc-import-machine-list { display: flex; flex-wrap: wrap; gap: 6px; }
      .mc-import-machine-chip { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); border-radius: 999px; padding: 3px 10px; font-size: var(--mc-font-tiny); }
      .mc-import-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
      .mc-import-option { text-align: left; display: flex; flex-direction: column; gap: 4px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); color: inherit; padding: 10px 12px; font: inherit; cursor: pointer; }
      .mc-import-option strong { font-size: var(--mc-font-small); }
      .mc-import-option span { font-size: var(--mc-font-tiny); color: var(--dsw-alias-label-secondary); line-height: 1.5; }
      .mc-import-option.active { border-color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, var(--dsw-alias-bg-layer-2)); }
      .mc-import-check { display: flex; align-items: center; gap: 8px; font-size: var(--mc-font-small); cursor: pointer; }
      .mc-import-cred-row { display: flex; align-items: center; gap: 8px; justify-content: space-between; padding: 4px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); }
      .mc-import-cred-ref { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--mc-font-tiny); }
      .mc-import-cred-badge { font-size: var(--mc-font-tiny); border-radius: 999px; padding: 1px 8px; border: 1px solid var(--dsw-alias-border-l2); }
      .mc-import-cred-badge.ok { color: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-state-success-primary); }
      .mc-import-cred-badge.miss { color: var(--dsw-alias-state-warn-primary); border-color: var(--dsw-alias-state-warn-primary); }
.mc-cell { min-width: 0; }
      .mc-input-action-wrap { position: relative; display: flex; width: 100%; min-width: 0; }
      .mc-input-action-wrap .mc-input { padding-right: 58px; }
      .mc-secret-wrap { position: relative; display: flex; align-items: center; width: 100%; min-width: 0; }
      .mc-secret-wrap .mc-input { padding-right: 36px; }
      .mc-secret-toggle { position: absolute; right: 4px; top: 50%; transform: translateY(-50%); display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }
      .mc-secret-toggle:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
      .mc-secret-toggle:disabled { opacity: .45; cursor: default; }
      .mc-input-inline-btn { position: absolute; right: 3px; top: 50%; transform: translateY(-50%); height: 24px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); font: inherit; font-size: var(--mc-font-tiny); line-height: 1; cursor: pointer; white-space: nowrap; }
      .mc-input-inline-btn:hover { border-color: var(--dsw-alias-brand-primary); }
      .mc-input-inline-btn:disabled { opacity: .5; cursor: default; }
      .mc-credential-modal { width: min(480px, 100%); }
      .mc-credential-modal-ref { display: flex; align-items: center; gap: 6px; font-size: var(--mc-font-small); }
      .mc-credential-modal-ref code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--dsw-alias-brand-primary); }
      .mc-credential-modal-clear { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
      @media (max-width: 720px) {
        .mc-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
        .mc-list-pane { max-height: 180px; }
        .mc-settings-row { grid-template-columns: minmax(0, 1fr); }
      }
      @media (max-width: 520px) {
        .mc-grid { grid-template-columns: minmax(0, 1fr); }
        .mc-editor { padding: 0 12px 16px; }
        .mc-editor-head { margin: 0 -12px 12px; padding: 12px 12px 10px; }
      }
    `

    function SettingsView({ t, localeCode, onBack }) {
      const [settings, setSettings] = React.useState(null)
      const [settingsLoading, setSettingsLoading] = React.useState(true)
      const [settingsLoaded, setSettingsLoaded] = React.useState(false)
      const [provider, setProvider] = React.useState('')
      const [model, setModel] = React.useState('')
      const [providers, setProviders] = React.useState([])
      const [models, setModels] = React.useState([])
      const [modelsBusy, setModelsBusy] = React.useState(false)
      const [settingsBusy, setSettingsBusy] = React.useState(false)
      const [settingsMessage, setSettingsMessage] = React.useState(null)
      const [settingsError, setSettingsError] = React.useState(null)
      const [injectionAll, setInjectionAll] = React.useState(false)
      const [injectionLimit, setInjectionLimit] = React.useState('2')
      const [injectionBusy, setInjectionBusy] = React.useState(false)
      const [injectionMessage, setInjectionMessage] = React.useState(null)
      const [injectionError, setInjectionError] = React.useState(null)
      const [fields, setFields] = React.useState([])
      const [fieldsLoading, setFieldsLoading] = React.useState(true)
      const [fieldsLoaded, setFieldsLoaded] = React.useState(false)
      const [fieldsBusy, setFieldsBusy] = React.useState(false)
      const [fieldsMessage, setFieldsMessage] = React.useState(null)
      const [fieldsError, setFieldsError] = React.useState(null)
      const [policySource, setPolicySource] = React.useState(null)
      const [policyText, setPolicyText] = React.useState('')
      const [policyBusy, setPolicyBusy] = React.useState(false)
      const [policyLoading, setPolicyLoading] = React.useState(true)
      const [policyLoaded, setPolicyLoaded] = React.useState(false)
      const [policyMessage, setPolicyMessage] = React.useState(null)
      const [policyError, setPolicyError] = React.useState(null)
      const [tab, setTab] = React.useState('ai')
      const [promptMode, setPromptMode] = React.useState('local-init')
      const [promptData, setPromptData] = React.useState(null)
      const [promptLoading, setPromptLoading] = React.useState(true)
      const [promptLoaded, setPromptLoaded] = React.useState(false)
      const [promptError, setPromptError] = React.useState(null)
      const modelRequestRef = React.useRef(0)
      const policyRequestRef = React.useRef(0)
      const promptRequestRef = React.useRef(0)

      const explainError = cause => {
        if (cause?.code === 'no-model') return t('noModelConfigured')
        return String(cause?.message ?? cause)
      }

      const loadSettings = async () => {
        setSettingsLoading(true)
        setSettingsError(null)
        try {
          const payload = await apiGet('/settings')
          setSettings(payload)
          setProviders(Array.isArray(payload.providers) ? payload.providers : [])
          setModels(Array.isArray(payload.models) ? payload.models : [])
          setProvider(typeof payload.config?.provider === 'string' ? payload.config.provider : '')
          setModel(typeof payload.config?.model === 'string' ? payload.config.model : '')
          setSettingsLoaded(true)
        } catch (cause) {
          setSettingsLoaded(false)
          setSettingsError(explainError(cause))
        } finally {
          setSettingsLoading(false)
        }
      }

      const loadInjectionSettings = async () => {
        try {
          const payload = await apiGet('/injection-settings')
          if (payload.serviceLimit === 'all') {
            setInjectionAll(true)
            setInjectionLimit('2')
          } else {
            setInjectionAll(false)
            setInjectionLimit(String(typeof payload.serviceLimit === 'number' ? payload.serviceLimit : 2))
          }
        } catch (cause) {
          setInjectionError(explainError(cause))
        }
      }

      const loadFields = async () => {
        setFieldsLoading(true)
        setFieldsError(null)
        try {
          const payload = await apiGet('/fields')
          setFields((Array.isArray(payload.fields) ? payload.fields : []).map(field => ({
            key: field.key ?? '',
            label: field.label ?? '',
            description: field.description ?? '',
            collect: field.collect ?? '',
          })))
          setFieldsLoaded(true)
        } catch (cause) {
          setFieldsLoaded(false)
          setFieldsError(explainError(cause))
        } finally {
          setFieldsLoading(false)
        }
      }

      const loadPolicy = async (targetLocale) => {
        const requestId = policyRequestRef.current + 1
        policyRequestRef.current = requestId
        setPolicyLoading(true)
        setPolicyError(null)
        try {
          const payload = await apiGet(`/policy?locale=${encodeURIComponent(targetLocale)}`)
          if (policyRequestRef.current !== requestId) return
          setPolicySource(typeof payload.source === 'string' ? payload.source : null)
          setPolicyText(typeof payload.text === 'string' ? payload.text : '')
          setPolicyLoaded(true)
        } catch (cause) {
          if (policyRequestRef.current !== requestId) return
          setPolicyLoaded(false)
          setPolicyError(explainError(cause))
        } finally {
          if (policyRequestRef.current === requestId) setPolicyLoading(false)
        }
      }

      const loadPrompt = async (mode, targetLocale) => {
        const requestId = promptRequestRef.current + 1
        promptRequestRef.current = requestId
        setPromptLoading(true)
        setPromptError(null)
        try {
          const payload = await apiGet(`/prompt?mode=${encodeURIComponent(mode)}&locale=${encodeURIComponent(targetLocale)}`)
          if (promptRequestRef.current !== requestId) return
          setPromptData(payload)
          setPromptLoaded(true)
        } catch (cause) {
          if (promptRequestRef.current !== requestId) return
          setPromptLoaded(false)
          setPromptError(explainError(cause))
        } finally {
          if (promptRequestRef.current === requestId) setPromptLoading(false)
        }
      }

      React.useEffect(() => {
        loadSettings()
        loadFields()
        loadInjectionSettings()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      React.useEffect(() => {
        if (tab !== 'prompt') return undefined
        let live = true
        const run = async () => {
          if (!live) return
          await loadPrompt(promptMode, localeCode)
        }
        run()
        return () => { live = false }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [tab, promptMode, localeCode])

      React.useEffect(() => {
        let live = true
        const run = async () => {
          if (!live) return
          await loadPolicy(localeCode)
        }
        run()
        return () => { live = false }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [localeCode])

      const onProviderChange = async value => {
        const requestId = modelRequestRef.current + 1
        modelRequestRef.current = requestId
        setProvider(value)
        setModel('')
        setModels([])
        setModelsBusy(value !== '')
        setSettingsError(null)
        setSettingsMessage(null)
        if (value === '') {
          setModelsBusy(false)
          return
        }
        try {
          const payload = await apiGet(`/models?provider=${encodeURIComponent(value)}`)
          if (modelRequestRef.current !== requestId) return
          setModels(Array.isArray(payload.models) ? payload.models : [])
        } catch {
          if (modelRequestRef.current === requestId) setModels([])
        } finally {
          if (modelRequestRef.current === requestId) setModelsBusy(false)
        }
      }

      const onSaveSettings = async () => {
        if (provider !== '' && model.trim().length === 0) {
          setSettingsError(t('settingsModelRequired'))
          return
        }
        setSettingsBusy(true)
        setSettingsError(null)
        setSettingsMessage(null)
        const nextProvider = provider.trim()
        const nextModel = nextProvider === '' ? '' : model.trim()
        try {
          const payload = await apiPost('/settings', { provider: nextProvider, model: nextModel })
          setSettings(prev => ({ ...(prev ?? {}), config: payload.config }))
          setProvider(payload.config.provider)
          setModel(payload.config.model)
          setSettingsLoaded(true)
          setSettingsMessage(t('settingsSaved'))
          if (!policyLoaded) await loadPolicy(localeCode)
        } catch (cause) {
          setSettingsError(explainError(cause))
        } finally {
          setSettingsBusy(false)
        }
      }

      const onSavePolicy = async () => {
        setPolicyBusy(true)
        setPolicyError(null)
        setPolicyMessage(null)
        try {
          const payload = await apiPost('/policy', { locale: localeCode, text: policyText })
          setPolicySource(typeof payload.source === 'string' ? payload.source : null)
          if (typeof payload.text === 'string') setPolicyText(payload.text)
          setPolicyLoaded(true)
          setPolicyMessage(t('policySaved'))
        } catch (cause) {
          setPolicyError(explainError(cause))
        } finally {
          setPolicyBusy(false)
        }
      }

      const onResetPolicy = async () => {
        setPolicyBusy(true)
        setPolicyError(null)
        setPolicyMessage(null)
        try {
          const payload = await apiPost('/policy/reset', { locale: localeCode })
          if (typeof payload.text === 'string') {
            setPolicySource(typeof payload.source === 'string' ? payload.source : null)
            setPolicyText(payload.text)
            setPolicyLoaded(true)
            setPolicyMessage(t('policyResetDone'))
          } else {
            setPolicySource(null)
            setPolicyText('')
            setPolicyLoaded(false)
            setPolicyError(payload.translationError?.code === 'no-model' ? t('noModelConfigured') : null)
            setPolicyMessage(t('policyResetDone'))
          }
        } catch (cause) {
          setPolicyError(explainError(cause))
        } finally {
          setPolicyBusy(false)
        }
      }

      const updateField = (index, patch) => {
        setFields(list => list.map((field, at) => at === index ? { ...field, ...patch } : field))
        setFieldsMessage(null)
        if (fieldsError !== null) setFieldsError(null)
      }

      const addField = () => {
        setFields(list => [...list, { key: '', label: '', description: '', collect: '' }])
        setFieldsMessage(null)
      }

      const removeField = index => {
        setFields(list => list.filter((_, at) => at !== index))
        setFieldsMessage(null)
      }

      const onSaveFields = async () => {
        if (!fieldsLoaded) return
        setFieldsBusy(true)
        setFieldsError(null)
        setFieldsMessage(null)
        try {
          const payload = await apiPost('/fields/save', { fields })
          setFields((Array.isArray(payload.fields) ? payload.fields : []).map(field => ({
            key: field.key ?? '',
            label: field.label ?? '',
            description: field.description ?? '',
            collect: field.collect ?? '',
          })))
          setFieldsMessage(t('fieldsSaved'))
        } catch (cause) {
          setFieldsError(explainError(cause))
        } finally {
          setFieldsBusy(false)
        }
      }

      const onSaveInjection = async () => {
        let serviceLimit
        if (injectionAll) {
          serviceLimit = 'all'
        } else {
          const raw = injectionLimit.trim()
          if (!/^\d+$/u.test(raw)) {
            setInjectionError(t('settingsInjectionInvalid'))
            setInjectionMessage(null)
            return
          }
          serviceLimit = Number(raw)
        }
        setInjectionBusy(true)
        setInjectionError(null)
        setInjectionMessage(null)
        try {
          const payload = await apiPost('/injection-settings', { serviceLimit })
          if (payload.serviceLimit === 'all') {
            setInjectionAll(true)
          } else {
            setInjectionAll(false)
            setInjectionLimit(String(typeof payload.serviceLimit === 'number' ? payload.serviceLimit : 2))
          }
          setInjectionMessage(t('settingsInjectionSaved'))
        } catch (cause) {
          setInjectionError(explainError(cause))
        } finally {
          setInjectionBusy(false)
        }
      }

      const providerOptions = [
        { value: '', label: t('settingsFollowDefault') },
        ...providers.map(item => ({ value: item.id, label: item.name && item.name !== item.id ? `${item.name} (${item.id})` : item.id })),
      ]
      const modelOptions = models.map(item => ({
        value: item.id,
        label: item.name && item.name !== item.id ? `${item.name} (${item.id})` : item.id,
      }))
      const defaultSelection = settings?.defaultSelection

      const aiBlock = h('div', { key: 'ai', className: 'mc-settings-section' }, [
          h('h3', { key: 'title', children: t('settingsAiTitle') }),
          h('div', { key: 'hint', className: 'mc-hint', children: t('settingsAiHint') }),
          settingsLoading === true && settingsLoaded === false
            ? h('div', { key: 'loading', className: 'mc-hint', children: t('settingsLoading') })
            : settingsError !== null && settingsLoaded === false
              ? h('div', { key: 'load-error', className: 'mc-settings-actions' }, [
                  h('span', { key: 'err', className: 'mc-settings-status error', role: 'alert', children: settingsError }),
                  h('button', { key: 'retry', type: 'button', className: 'mc-btn', onClick: loadSettings, children: t('retry') }),
                ])
              : [
                  h('div', { key: 'default', className: 'mc-hint', children: defaultSelection !== undefined
                    ? t('settingsDefaultNow', defaultSelection)
                    : t('settingsDefaultUnknown') }),
                  h('div', { key: 'row', className: 'mc-settings-row' }, [
                    h(Field, { key: 'provider', label: t('settingsProvider') },
                      h(SelectInput, {
                        value: provider,
                        options: providerOptions,
                        ariaLabel: t('settingsProvider'),
                        disabled: settingsBusy === true,
                        onChange: onProviderChange,
                      })),
                    h(Field, { key: 'model', label: t('settingsModel') },
                      provider === ''
                        ? h(TextInput, { value: '', placeholder: t('settingsFollowDefault'), ariaLabel: t('settingsModel'), disabled: true, onChange: () => {} })
                        : modelsBusy === true
                          ? h(TextInput, { value: model, placeholder: t('settingsModelsLoading'), ariaLabel: t('settingsModel'), disabled: true, onChange: () => {} })
                          : modelOptions.length > 0
                            ? h(SelectInput, {
                                value: model,
                                options: [{ value: '', label: t('settingsModelRequired') }, ...modelOptions],
                                ariaLabel: t('settingsModel'),
                                disabled: settingsBusy === true,
                                onChange: value => { setModel(value); setSettingsMessage(null) },
                              })
                            : h(TextInput, {
                                value: model,
                                placeholder: t('settingsNoModels'),
                                ariaLabel: t('settingsModel'),
                                disabled: settingsBusy === true,
                                onChange: value => { setModel(value); setSettingsMessage(null) },
                              })),
                  ]),
                  h('div', { key: 'actions', className: 'mc-settings-actions' }, [
                    h('button', {
                      key: 'save',
                      type: 'button',
                      className: 'mc-btn primary',
                      disabled: settingsBusy === true || modelsBusy === true,
                      onClick: onSaveSettings,
                      children: t('settingsSave'),
                    }),
                    h('button', { key: 'back', type: 'button', className: 'mc-btn', onClick: onBack, children: t('settingsBack') }),
                    settingsMessage === null ? null : h('span', { key: 'msg', className: 'mc-settings-status ok', children: settingsMessage }),
                    settingsError === null ? null : h('span', { key: 'err', className: 'mc-settings-status error', role: 'alert', children: settingsError }),
                  ]),
                ],
        ])

      const injectionBlock = h('div', { key: 'injection', className: 'mc-settings-section' }, [
          h('h3', { key: 'title', children: t('settingsInjectionTitle') }),
          h('div', { key: 'hint', className: 'mc-hint', children: t('settingsInjectionHint') }),
          h('div', { key: 'example', className: 'mc-hint', children: t('settingsInjectionExample') }),
          h('div', { key: 'row', className: 'mc-settings-row' }, [
            h(Field, { key: 'mode', label: t('settingsInjectionModeLabel') },
              h(SelectInput, {
                value: injectionAll ? 'all' : 'limit',
                ariaLabel: t('settingsInjectionModeLabel'),
                disabled: injectionBusy === true,
                options: [
                  { value: 'limit', label: t('settingsInjectionModeLimit') },
                  { value: 'all', label: t('settingsInjectionModeAll') },
                ],
                onChange: value => {
                  setInjectionAll(value === 'all')
                  setInjectionMessage(null)
                  if (injectionError !== null) setInjectionError(null)
                },
              })),
            injectionAll === true
              ? null
              : h(Field, { key: 'limit', label: t('settingsInjectionLimitLabel') },
                  h(TextInput, {
                    type: 'number',
                    value: injectionLimit,
                    placeholder: t('settingsInjectionLimitPlaceholder'),
                    ariaLabel: t('settingsInjectionLimitLabel'),
                    disabled: injectionBusy === true,
                    onChange: value => {
                      setInjectionLimit(value)
                      setInjectionMessage(null)
                      if (injectionError !== null) setInjectionError(null)
                    },
                  })),
          ]),
          h('div', { key: 'actions', className: 'mc-settings-actions' }, [
            h('button', {
              key: 'save',
              type: 'button',
              className: 'mc-btn primary',
              disabled: injectionBusy === true,
              onClick: onSaveInjection,
              children: t('settingsInjectionSave'),
            }),
            h('button', { key: 'back', type: 'button', className: 'mc-btn', onClick: onBack, children: t('settingsBack') }),
            injectionMessage === null ? null : h('span', { key: 'msg', className: 'mc-settings-status ok', children: injectionMessage }),
            injectionError === null ? null : h('span', { key: 'err', className: 'mc-settings-status error', role: 'alert', children: injectionError }),
          ]),
        ])

      const policyBlock = h('div', { key: 'policy', className: 'mc-settings-section' }, [
          h('div', { key: 'title-row', className: 'mc-prompt-policy-head' }, [
            h('h3', { key: 'title', children: t('promptPolicyTitle') }),
            h('span', { key: 'badge', className: 'mc-prompt-scope-badge scope-source', children: t('promptPolicyBadge') }),
          ]),
          h('div', { key: 'hint', className: 'mc-hint', children: t('policyHint') }),
          policySource === null
            ? null
            : h('div', {
                key: 'source',
                className: 'mc-hint',
                children: policySource === 'override'
                  ? t('policySourceOverride')
                  : policySource === 'translated'
                    ? t('policySourceTranslated')
                    : t('policySourceBase'),
              }),
          policyLoading === true && policyLoaded === false
            ? h('div', { key: 'loading', className: 'mc-hint', children: t('policyLoading') })
            : policyLoaded === false
              ? h('div', { key: 'load-error', className: 'mc-settings-actions' }, [
                  h('span', { key: 'err', className: 'mc-settings-status error', role: 'alert', children: policyError ?? t('errorLoad') }),
                  h('button', { key: 'retry', type: 'button', className: 'mc-btn', onClick: () => loadPolicy(localeCode), children: t('retry') }),
                ])
              : h(TextArea, {
                  key: 'editor',
                  value: policyText,
                  rows: 14,
                  mono: true,
                  placeholder: t('policyTitle'),
                  ariaLabel: t('policyTitle'),
                  disabled: policyBusy === true,
                  onChange: value => { setPolicyText(value); setPolicyMessage(null); if (policyError !== null) setPolicyError(null) },
                }),
          h('div', { key: 'actions', className: 'mc-settings-actions' }, [
            h('button', {
              key: 'save',
              type: 'button',
              className: 'mc-btn primary',
              disabled: policyBusy === true || policyLoaded === false,
              onClick: onSavePolicy,
              children: t('policySave'),
            }),
            h('button', {
              key: 'reset',
              type: 'button',
              className: 'mc-btn',
              disabled: policyBusy === true || policyLoading === true,
              onClick: onResetPolicy,
              children: t('policyReset'),
            }),
            policyMessage === null ? null : h('span', { key: 'msg', className: 'mc-settings-status ok', children: policyMessage }),
            policyError !== null && policyLoaded === true ? h('span', { key: 'err', className: 'mc-settings-status error', role: 'alert', children: policyError }) : null,
          ]),
        ])

      const fieldsBlock = h('div', { key: 'fields', className: 'mc-settings-section' }, [
          h('h3', { key: 'title', children: t('fieldsTitle') }),
          h('div', { key: 'hint', className: 'mc-hint', children: t('fieldsHint') }),
          fieldsLoading === true && fieldsLoaded === false
            ? h('div', { key: 'loading', className: 'mc-hint', children: t('fieldsLoading') })
            : fieldsLoaded === false
              ? h('div', { key: 'load-error', className: 'mc-settings-actions' }, [
                  h('span', { key: 'err', className: 'mc-settings-status error', role: 'alert', children: fieldsError ?? t('errorLoad') }),
                  h('button', { key: 'retry', type: 'button', className: 'mc-btn', onClick: loadFields, children: t('retry') }),
                ])
              : [
                  ...fields.map((field, index) => h('div', { key: index, className: 'mc-field-def' }, [
                    h('div', { key: 'head', className: 'mc-field-def-head' }, [
                      h(TextInput, {
                        key: 'key',
                        value: field.key,
                        placeholder: t('fieldKey'),
                        ariaLabel: t('fieldKey'),
                        disabled: fieldsBusy === true,
                        onChange: value => updateField(index, { key: value }),
                      }),
                      h(TextInput, {
                        key: 'label',
                        value: field.label,
                        placeholder: t('fieldLabel'),
                        ariaLabel: t('fieldLabel'),
                        disabled: fieldsBusy === true,
                        onChange: value => updateField(index, { label: value }),
                      }),
                      h(TextInput, {
                        key: 'description',
                        value: field.description,
                        placeholder: t('fieldDescription'),
                        ariaLabel: t('fieldDescription'),
                        disabled: fieldsBusy === true,
                        onChange: value => updateField(index, { description: value }),
                      }),
                      h('button', {
                        key: 'remove',
                        type: 'button',
                        className: 'mc-btn danger',
                        disabled: fieldsBusy === true,
                        onClick: () => removeField(index),
                        children: t('fieldRemove'),
                      }),
                    ]),
                    h(TextArea, {
                      key: 'collect',
                      value: field.collect,
                      rows: 6,
                      mono: true,
                      placeholder: t('fieldScriptPlaceholder'),
                      ariaLabel: t('fieldScript'),
                      disabled: fieldsBusy === true,
                      onChange: value => updateField(index, { collect: value }),
                    }),
                  ])),
                  h('div', { key: 'actions', className: 'mc-settings-actions' }, [
                    h('button', {
                      key: 'add',
                      type: 'button',
                      className: 'mc-btn',
                      disabled: fieldsBusy === true,
                      onClick: addField,
                      children: t('fieldAdd'),
                    }),
                    h('button', {
                      key: 'save',
                      type: 'button',
                      className: 'mc-btn primary',
                      disabled: fieldsBusy === true || !fieldsLoaded,
                      onClick: onSaveFields,
                      children: t('saveFields'),
                    }),
                    fieldsMessage === null ? null : h('span', { key: 'msg', className: 'mc-settings-status ok', children: fieldsMessage }),
                    fieldsError === null ? null : h('span', { key: 'err', className: 'mc-settings-status error', role: 'alert', children: fieldsError }),
                  ]),
                ],
        ])

      const segmentLabel = id => t(PROMPT_SEGMENT_LABELS[id] ?? id)
      const scopeLabel = scope => t(PROMPT_SCOPE_LABELS[scope] ?? scope)
      const currentModeEntry = PROMPT_MODE_TABS.find(item => item[0] === promptMode) ?? PROMPT_MODE_TABS[0]
      const currentModeLabel = t(currentModeEntry[1])
      const promptSegments = Array.isArray(promptData?.segments) ? promptData.segments : []

      return h('div', { className: 'mc-settings' }, [
        h('h2', { key: 'heading', className: 'mc-settings-heading', children: t('settingsTitle') }),
        h('div', { key: 'tabs', className: 'mc-settings-tabs', role: 'tablist' }, [
          ['ai', 'settingsTabAi'],
          ['prompt', 'settingsTabPrompt'],
          ['fields', 'settingsTabFields'],
          ['injection', 'settingsTabInjection'],
        ].map(([id, labelKey]) => h('button', {
          key: id,
          type: 'button',
          role: 'tab',
          className: `mc-settings-tab${tab === id ? ' active' : ''}`,
          'aria-selected': tab === id ? 'true' : 'false',
          onClick: () => setTab(id),
          children: t(labelKey),
        }))),

        tab === 'ai'
          ? h('div', { key: 'ai-wrap', className: 'mc-settings-page' }, [aiBlock])
          : null,

        tab === 'injection'
          ? h('div', { key: 'injection-wrap', className: 'mc-settings-page' }, [injectionBlock])
          : null,

        tab === 'prompt'
          ? h('div', { key: 'prompt-wrap', className: 'mc-settings-page' }, [
              h('div', { key: 'prompt', className: 'mc-prompt-workspace' }, [
                h('div', { key: 'header', className: 'mc-prompt-header' }, [
                  h('h3', { key: 'title', children: t('promptTitle') }),
                  h('div', { key: 'hint', className: 'mc-hint', children: t('promptHint') }),
                ]),
                h('div', { key: 'modes', className: 'mc-prompt-modes' }, PROMPT_MODE_TABS.map(([id, labelKey]) => h('button', {
                  key: id,
                  type: 'button',
                  className: `mc-prompt-mode-btn${promptMode === id ? ' active' : ''}`,
                  'aria-pressed': promptMode === id ? 'true' : 'false',
                  onClick: () => setPromptMode(id),
                  children: t(labelKey),
                }))),
                promptLoading === true && promptLoaded === false
                  ? h('div', { key: 'loading', className: 'mc-hint', children: t('promptLoading') })
                  : promptLoaded === false
                    ? h('div', { key: 'load-error', className: 'mc-settings-actions' }, [
                        h('span', { key: 'err', className: 'mc-settings-status error', role: 'alert', children: promptError ?? t('promptLoadFailed') }),
                        h('button', { key: 'retry', type: 'button', className: 'mc-btn', onClick: () => loadPrompt(promptMode, localeCode), children: t('retry') }),
                      ])
                    : [
                        h('div', { key: 'note', className: 'mc-prompt-compose-note', children: t('promptComposedNote', { count: promptSegments.length, mode: currentModeLabel }) }),
                        h('div', { key: 'chips', className: 'mc-prompt-chip-row' }, [
                          h('div', { key: 'chip-heading', className: 'mc-prompt-chip scope-all' }, [
                            h('span', { key: 'num', className: 'mc-prompt-chip-num', children: '0' }),
                            h('span', { key: 'label', className: 'mc-prompt-chip-label', children: currentModeLabel }),
                            h('span', { key: 'scope', className: 'mc-prompt-chip-scope', children: t('promptFixedBadge') }),
                          ]),
                          ...promptSegments.flatMap((segment, index) => [
                            h('span', { key: `arrow-${segment.id}`, className: 'mc-prompt-chip-arrow', children: '→' }),
                            h('div', { key: `chip-${segment.id}`, className: `mc-prompt-chip scope-${segment.scope}` }, [
                              h('span', { key: 'num', className: 'mc-prompt-chip-num', children: String(index + 1) }),
                              h('span', { key: 'label', className: 'mc-prompt-chip-label', children: segmentLabel(segment.id) }),
                              h('span', { key: 'scope', className: 'mc-prompt-chip-scope', children: scopeLabel(segment.scope) }),
                            ]),
                          ]),
                        ]),
                        h('div', { key: 'heading-card', className: 'mc-prompt-card' }, [
                          h('div', { key: 'head', className: 'mc-prompt-card-head' }, [
                            h('span', { key: 'title', className: 'mc-prompt-segment-title', children: currentModeLabel }),
                            h('span', { key: 'badge', className: 'mc-prompt-scope-badge scope-all', children: t('promptFixedBadge') }),
                          ]),
                          h('pre', { key: 'text', className: 'mc-prompt-segment-text', children: promptData?.heading ?? '' }),
                        ]),
                        ...promptSegments.map((segment, index) => h('div', { key: `segment-${segment.id}`, className: 'mc-prompt-segment' }, [
                          h('div', { key: 'head', className: 'mc-prompt-segment-head' }, [
                            h('span', { key: 'index', className: 'mc-prompt-segment-index', children: String(index + 1).padStart(2, '0') }),
                            h('span', { key: 'title', className: 'mc-prompt-segment-title', children: segmentLabel(segment.id) }),
                            h('span', { key: 'scope', className: `mc-prompt-scope-badge scope-${segment.scope}`, children: scopeLabel(segment.scope) }),
                          ]),
                          h('pre', { key: 'text', className: 'mc-prompt-segment-text', children: segment.text }),
                        ])),
                      ],
              ]),
              policyBlock,
            ])
          : null,

        tab === 'fields'
          ? h('div', { key: 'fields-wrap', className: 'mc-settings-page' }, [fieldsBlock])
          : null,
      ])
    }

    function MachineContextSettingsSection(props) {
      const t = makeTranslate(props?.t)
      const localeCode = typeof props?.getLocaleCode === 'function' ? props.getLocaleCode() : 'zh'
      const onOpenPanel = () => {
        const opened = typeof props?.openPanel === 'function' && props.openPanel() === true
        if (opened && typeof props?.close === 'function') props.close()
      }
      return h('div', { className: 'mc-settings-host' }, [
        h('style', { key: 'style', children: STYLE }),
        h('div', { key: 'hostbar', className: 'mc-settings-hostbar' }, [
          h('span', { key: 'hint', className: 'mc-hint', children: t('settingsHostHint') }),
          h('button', { key: 'open', type: 'button', className: 'mc-btn primary', onClick: onOpenPanel, children: t('openPanel') }),
        ]),
        h('div', { key: 'settings', className: 'mc-settings-host-body' }, h(SettingsView, {
          t,
          localeCode,
          onBack: () => undefined,
        })),
      ])
    }

    function MachineContextPanel(props) {
      const t = makeTranslate(props?.t)
      const localeCode = typeof props?.getLocaleCode === 'function'
        ? props.getLocaleCode()
        : (typeof props?.localeCode === 'string' && props.localeCode.length > 0 ? props.localeCode : 'zh')
      const [view, setView] = React.useState('machines')
      const [starting, setStarting] = React.useState(null)
      const [state, setState] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [selectedId, setSelectedId] = React.useState(null)
      const [tagsText, setTagsText] = React.useState('')
      const [isNew, setIsNew] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [detecting, setDetecting] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [confirmDelete, setConfirmDelete] = React.useState(false)
      const [loading, setLoading] = React.useState(true)
      const [loadFailed, setLoadFailed] = React.useState(false)
      const [dirty, setDirty] = React.useState(false)
      const [credentialTarget, setCredentialTarget] = React.useState(null)
      const [credentialSecret, setCredentialSecret] = React.useState('')
      const [credentialBusy, setCredentialBusy] = React.useState(false)
      const [credentialConfirm, setCredentialConfirm] = React.useState(null)
      const [serviceContext, setServiceContext] = React.useState(null)
      const [serviceDraft, setServiceDraft] = React.useState(null)
      const [serviceConfirmDelete, setServiceConfirmDelete] = React.useState(false)
      const [expanded, setExpanded] = React.useState({})
      const [remoteForm, setRemoteForm] = React.useState(null)
      const fileInputRef = React.useRef(null)
      const credentialLookupRef = React.useRef(0)
      const [exportBusy, setExportBusy] = React.useState(false)
      const [importBusy, setImportBusy] = React.useState(false)
      const [importDoc, setImportDoc] = React.useState(null)
      const [importMode, setImportMode] = React.useState('merge')
      const [keepCredentialRefs, setKeepCredentialRefs] = React.useState(true)
      const [importError, setImportError] = React.useState(null)
      const [missingDialog, setMissingDialog] = React.useState(null)
      const [keyPicker, setKeyPicker] = React.useState(null)
      const [keyStatusExtra, setKeyStatusExtra] = React.useState({})
      const [lanDropOpen, setLanDropOpen] = React.useState(false)
      const [lanDropReceiveOpen, setLanDropReceiveOpen] = React.useState(false)
      const [windowsAuxOpen, setWindowsAuxOpen] = React.useState(false)
      const [drag, setDrag] = React.useState(null)
      const [settle, setSettle] = React.useState(null)
      const [localOrder, setLocalOrder] = React.useState(null)
      const listPaneRef = React.useRef(null)
      const dragRef = React.useRef(null)
      const pointerY = React.useRef(0)
      const settleTimer = React.useRef(undefined)
      const stopDragRef = React.useRef(null)
      const reorderPendingRef = React.useRef(false)
      const effectiveKeyStatus = {
        ...(state?.keyStatus !== null && typeof state?.keyStatus === 'object' ? state.keyStatus : {}),
        ...keyStatusExtra,
      }

      React.useEffect(
        () => () => {
          stopDragRef.current?.()
          if (settleTimer.current !== undefined) clearTimeout(settleTimer.current)
        },
        [],
      )

      const loadMachine = React.useCallback(machine => {
        credentialLookupRef.current += 1
        setCredentialTarget(null)
        setCredentialSecret('')
        setCredentialConfirm(null)
        setKeyPicker(null)
        setKeyStatusExtra({})
        setDirty(false)
        if (machine === null || machine === undefined) {
          setDraft(null)
          setSelectedId(null)
          setTagsText('')
          setIsNew(false)
          setConfirmDelete(false)
          return
        }
        setDraft(normalizeDraft(machine))
        setSelectedId(machine.id)
        setTagsText(Array.isArray(machine.tags) ? machine.tags.join(', ') : '')
        setIsNew(false)
        setConfirmDelete(false)
        setExpanded(prev => prev[machine.id] === true ? prev : { ...prev, [machine.id]: true })
      }, [])

      const refresh = async (preferId) => {
        setLoading(true)
        try {
          const payload = await apiGet('/state')
          setState(payload.state)
          loadMachine(chooseMachine(payload.state, preferId))
          setError(null)
          setLoadFailed(false)
        } catch (cause) {
          setError(`${t('errorLoad')}：${String(cause?.message ?? cause)}`)
          setLoadFailed(true)
        } finally {
          setLoading(false)
        }
      }

      React.useEffect(() => {
        setLoading(true)
        refresh()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      // 初始化/更新会话由 AI 在其他面板保存后，机器列表在这里自动刷新（不打扰未保存的编辑）。
      React.useEffect(() => {
        if (view !== 'machines' || dirty === true || isNew === true) return undefined
        let cancelled = false
        const poll = async () => {
          if (
            cancelled || dirty === true || busy === true || detecting === true || starting !== null
            || loading === true || credentialTarget !== null || credentialBusy === true
            || credentialConfirm !== null || confirmDelete === true || serviceContext !== null
            || remoteForm !== null || importDoc !== null || missingDialog !== null || keyPicker !== null || lanDropOpen === true || lanDropReceiveOpen === true || windowsAuxOpen === true
            || dragRef.current !== null || reorderPendingRef.current === true
          ) return
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          try {
            const payload = await apiGet('/state')
            if (cancelled || dragRef.current !== null || reorderPendingRef.current === true) return
            setState(payload.state)
            loadMachine(chooseMachine(payload.state, selectedId))
          } catch {
            /* 轮询失败保持现状，手动刷新仍可用 */
          }
        }
        const timer = setInterval(poll, 2500)
        return () => {
          cancelled = true
          clearInterval(timer)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [view, dirty, isNew, busy, detecting, starting, loading, credentialTarget, credentialBusy, credentialConfirm, confirmDelete, selectedId, serviceContext, remoteForm, importDoc, missingDialog, keyPicker, lanDropOpen, lanDropReceiveOpen, windowsAuxOpen])

      const confirmDiscard = () => dirty !== true || window.confirm(t('discardConfirm'))

      const onSelect = machine => {
        if (!confirmDiscard()) return
        setError(null)
        setNotice(null)
        setServiceContext(null)
        setServiceDraft(null)
        setServiceConfirmDelete(false)
        loadMachine(machine)
        const missing = collectMissingCredentialRefs(machine, state)
        const missingKeys = missingKeyPathRows(machine, { ...(state?.keyStatus ?? {}), ...keyStatusExtra })
        if (missing.length > 0 || missingKeys.length > 0) {
          setMissingDialog({ machineId: machine?.id ?? '', machineName: machine?.name || t('noName'), refs: missing, keyPaths: missingKeys })
        } else {
          setMissingDialog(null)
        }
      }

      const onAdd = () => {
        if (!confirmDiscard()) return
        setError(null)
        setNotice(null)
        credentialLookupRef.current += 1
        setCredentialTarget(null)
        setCredentialSecret('')
        setCredentialConfirm(null)
        setServiceContext(null)
        setServiceDraft(null)
        setServiceConfirmDelete(false)
        setMissingDialog(null)
        setDraft(emptyMachine())
        setSelectedId(null)
        setTagsText('')
        setIsNew(true)
        setConfirmDelete(false)
        setDirty(false)
      }

      const onCancelNew = () => {
        setError(null)
        setNotice(null)
        setServiceContext(null)
        setServiceDraft(null)
        setServiceConfirmDelete(false)
        loadMachine(chooseMachine(state))
      }

      const onInitLocal = async () => {
        setStarting('init')
        setError(null)
        setNotice(null)
        try {
          const response = await apiPost('/sessions/init', { locale: localeCode })
          if (typeof response.sessionId === 'string' && typeof props?.openSession === 'function') {
            props.openSession(response.sessionId)
          }
          setNotice(t('sessionStarted', { title: response.title || t('initLocal') }))
        } catch (cause) {
          setError(`${t('sessionStartFailed')}：${String(cause?.message ?? cause)}`)
        } finally {
          setStarting(null)
        }
      }

      const onUpdateLocal = async () => {
        if (state?.currentMachineId === null || state?.currentMachineId === undefined) {
          setError(t('updateNeedsLocal'))
          setNotice(null)
          return
        }
        setStarting('update')
        setError(null)
        setNotice(null)
        try {
          const response = await apiPost('/sessions/update', { locale: localeCode })
          if (typeof response.sessionId === 'string' && typeof props?.openSession === 'function') {
            props.openSession(response.sessionId)
          }
          setNotice(t('sessionStarted', { title: response.title || t('updateLocal') }))
        } catch (cause) {
          setError(`${t('sessionStartFailed')}：${String(cause?.message ?? cause)}`)
        } finally {
          setStarting(null)
        }
      }

      const makeRemotePrefill = source => {
        const machine = source !== null && typeof source === 'object' ? source : {}
        const addresses = Array.isArray(machine.addresses) ? machine.addresses : []
        const lan = addresses.find(row => String(row?.type ?? '').toLowerCase() === 'lan' && typeof row?.value === 'string' && row.value.trim().length > 0)
        const host = lan?.value?.trim() || (typeof machine.hostname === 'string' ? machine.hostname.trim() : '')
        const accesses = Array.isArray(machine.access) ? machine.access : []
        const sshRow = accesses.find(row => String(row?.protocol ?? '').trim().toLowerCase() === 'ssh')
          ?? accesses.find(row => typeof row?.authRef === 'string' && row.authRef.trim().length > 0 || typeof row?.alias === 'string' && row.alias.trim().length > 0)
          ?? accesses[0]
        const alias = typeof sshRow?.alias === 'string' ? sshRow.alias.trim() : ''
        const keyPath = typeof sshRow?.keyPath === 'string' ? sshRow.keyPath.trim() : ''
        const keyMatch = /^~[\\/]\.ssh[\\/]([^\\/]+)$/u.exec(keyPath)
        return {
          method: 'ssh',
          host,
          port: typeof sshRow?.port === 'string' && sshRow.port.trim().length > 0 ? sshRow.port.trim() : '22',
          user: typeof sshRow?.user === 'string' ? sshRow.user.trim() : '',
          authType: 'keyFile',
          keyName: keyMatch === null ? '' : keyMatch[1],
          keyPath: keyMatch === null ? keyPath : '',
          keys: [],
          secret: '',
          privateKey: '',
          alias,
        }
      }

      const fetchLocalSshKeys = async () => {
        try {
          const payload = await apiGet('/remote/ssh-keys')
          return Array.isArray(payload.keys) ? payload.keys : []
        } catch {
          return []
        }
      }

      const existingPasswordRef = source => {
        const accesses = Array.isArray(source?.access) ? source.access : []
        const row = accesses.find(item => accessAuthTypeOf(item) === 'password' && typeof item?.authRef === 'string' && item.authRef.trim().length > 0)
        return row === undefined ? '' : row.authRef.trim()
      }

      const openRemoteForm = async (mode, machineId, targetName, prefillSource, error) => {
        const keys = await fetchLocalSshKeys()
        const prefill = makeRemotePrefill(prefillSource)
        const ref = existingPasswordRef(prefillSource)
        const existingSecret = ref.length > 0 ? await fetchCredentialValue(ref) : ''
        const authType = keys.length > 0 ? 'keyFile' : (prefill.alias.length > 0 ? 'agent' : 'password')
        const matchedKey = keys.find(key => key.name === prefill.keyName)
        setRemoteForm({
          mode,
          machineId,
          targetName,
          ...prefill,
          secret: existingSecret,
          authType,
          keyName: matchedKey !== undefined ? matchedKey.name : (keys.length > 0 ? keys[0].name : ''),
          keys,
          error,
        })
      }

      const startRemote = async (payload, fromModal) => {
        setStarting(payload.mode === 'update' ? 'remote-update' : 'remote-init')
        setError(null)
        setNotice(null)
        if (fromModal === true) setRemoteForm(prev => prev === null ? prev : { ...prev, error: null })
        try {
          const response = await apiPost('/remote/start', { ...payload, locale: localeCode })
          if (typeof response.sessionId === 'string' && typeof props?.openSession === 'function') {
            props.openSession(response.sessionId)
          }
          setNotice(t('sessionStarted', { title: response.title || (payload.mode === 'update' ? t('remoteUpdateTitle') : t('remoteInitTitle')) }))
          setRemoteForm(null)
          if (isNew === true) loadMachine(chooseMachine(state))
        } catch (cause) {
          const message = String(cause?.message ?? cause)
          if (fromModal === true) {
            setRemoteForm(prev => prev === null ? prev : { ...prev, error: message })
          } else {
            const machine = (state?.machines ?? []).find(item => item.id === payload.machineId) ?? draft ?? emptyMachine()
            await openRemoteForm(
              payload.mode,
              payload.machineId ?? '',
              typeof draft?.name === 'string' ? draft.name.trim() : '',
              machine,
              message,
            )
          }
        } finally {
          setStarting(null)
        }
      }

      const beginRemote = async mode => {
        if (mode === 'update' && (isNew === true || draft === null || typeof draft.id !== 'string' || draft.id.length === 0)) {
          setError(t('remoteUpdateNeedsSaved'))
          setNotice(null)
          return
        }
        if (!confirmDiscard()) return
        setError(null)
        setNotice(null)
        let machine = null
        if (draft !== null && typeof draft.id === 'string' && draft.id.length > 0) {
          machine = (state?.machines ?? []).find(item => item.id === draft.id) ?? null
        }
        if (mode === 'update' && machine === null) {
          setError(t('remoteUpdateNeedsSaved'))
          return
        }
        if (machine !== null && dirty === true) loadMachine(machine)
        if (mode === 'update' && machine !== null) {
          const sshRows = []
          if (Array.isArray(machine.access)) {
            machine.access.forEach((row, index) => {
              if (row !== null && typeof row === 'object' && String(row.protocol ?? '').trim().toLowerCase() === 'ssh') {
                sshRows.push({ row, index })
              }
            })
          }
          let reusable = sshRows.find(({ row }) => {
            const type = accessAuthTypeOf(row)
            if (type === 'privateKey') {
              const keyPath = typeof row.keyPath === 'string' ? row.keyPath.trim() : ''
              return keyPath.length > 0 && effectiveKeyStatus[keyPath]?.ok === true
            }
            if (type === 'password') {
              const ref = typeof row.authRef === 'string' ? row.authRef.trim() : ''
              return ref.length > 0 && state?.authStatus?.[ref]?.configured === true
            }
            return false
          })
          if (reusable === undefined) {
            reusable = sshRows.find(({ row }) => typeof row.alias === 'string' && row.alias.trim().length > 0)
          }
          if (reusable !== undefined) {
            startRemote({ mode: 'update', machineId: machine.id, accessIndex: reusable.index }, false)
            return
          }
        }
        const prefillSource = machine ?? draft ?? emptyMachine()
        await openRemoteForm(
          mode,
          machine?.id ?? (typeof draft?.id === 'string' ? draft.id : ''),
          typeof draft?.name === 'string' ? draft.name.trim() : (machine?.name ?? ''),
          prefillSource,
          null,
        )
      }

      const closeRemoteForm = () => {
        if (starting !== null) return
        setRemoteForm(null)
      }

      const onChangeRemoteField = (key, value) => {
        setRemoteForm(prev => prev === null ? prev : { ...prev, [key]: value, error: null })
      }

      const onSubmitRemoteForm = () => {
        if (remoteForm === null) return
        const host = typeof remoteForm.host === 'string' ? remoteForm.host.trim() : ''
        const alias = typeof remoteForm.alias === 'string' ? remoteForm.alias.trim() : ''
        const port = typeof remoteForm.port === 'string' ? remoteForm.port.trim() : '22'
        const invalid = remoteForm.authType === 'agent'
          ? (host.length === 0 && alias.length === 0)
          : host.length === 0
        const missingSecret = (remoteForm.authType === 'password' && remoteForm.secret.length === 0)
          || (remoteForm.authType === 'keyFile'
            && (typeof remoteForm.keyName !== 'string' || remoteForm.keyName.length === 0)
            && (typeof remoteForm.keyPath !== 'string' || remoteForm.keyPath.trim().length === 0))
        if (invalid || missingSecret) {
          setRemoteForm(prev => prev === null ? prev : { ...prev, error: t('remoteFormInvalid') })
          return
        }
        const connection = {
          method: 'ssh',
          host,
          port: port.length > 0 ? port : '22',
          user: remoteForm.user,
          authType: remoteForm.authType,
          alias,
          ...(remoteForm.authType === 'password' ? { secret: remoteForm.secret } : {}),
          ...(remoteForm.authType === 'keyFile'
            ? { keyName: remoteForm.keyName, keyPath: typeof remoteForm.keyPath === 'string' ? remoteForm.keyPath.trim() : '' }
            : {}),
        }
        startRemote({
          mode: remoteForm.mode,
          machineId: remoteForm.machineId || undefined,
          targetName: remoteForm.targetName,
          connection,
        }, true)
      }

      const onExport = async () => {
        if (exportBusy === true) return
        setExportBusy(true)
        setError(null)
        setNotice(null)
        try {
          const payload = await apiGet('/export')
          const blob = new Blob([`${JSON.stringify(payload.data, null, 2)}\n`], { type: 'application/json' })
          const url = URL.createObjectURL(blob)
          const anchor = document.createElement('a')
          anchor.href = url
          anchor.download = payload.filename || 'machine-context-export.json'
          document.body.appendChild(anchor)
          anchor.click()
          anchor.remove()
          setTimeout(() => { try { URL.revokeObjectURL(url) } catch { /* ignore */ } }, 2000)
          setNotice(t('exportDone'))
        } catch (cause) {
          setError(`${t('exportFailed')}：${String(cause?.message ?? cause)}`)
        } finally {
          setExportBusy(false)
        }
      }

      const onTriggerImport = () => {
        if (importBusy === true) return
        if (!confirmDiscard()) return
        setError(null)
        setNotice(null)
        setImportError(null)
        if (fileInputRef.current && typeof fileInputRef.current.click === 'function') fileInputRef.current.click()
      }

      const onPickImportFile = async event => {
        const input = event?.target
        const file = input?.files?.[0]
        if (input !== undefined && input !== null) {
          try { input.value = '' } catch { /* ignore */ }
        }
        if (file === undefined || file === null) return
        setImportBusy(true)
        setError(null)
        setNotice(null)
        setImportError(null)
        try {
          let text
          try { text = await file.text() } catch { throw new Error(t('importInvalidFile')) }
          let data
          try { data = JSON.parse(text) } catch { throw new Error(t('importInvalidFile')) }
          const payload = await apiPost('/import/preview', { data })
          setImportDoc({ data, preview: payload.preview })
          setImportMode('merge')
          setKeepCredentialRefs(true)
          setImportError(null)
        } catch (cause) {
          setError(`${t('importFailed')}：${String(cause?.message ?? cause)}`)
        } finally {
          setImportBusy(false)
        }
      }

      const onConfirmImport = async () => {
        if (importDoc === null || importBusy === true) return
        setImportBusy(true)
        setImportError(null)
        try {
          const response = await apiPost('/import', {
            data: importDoc.data,
            mode: importMode,
            keepCredentialRefs,
          })
          setState(response.state)
          setImportDoc(null)
          setServiceContext(null)
          setServiceDraft(null)
          setServiceConfirmDelete(false)
          setMissingDialog(null)
          setImportMode('merge')
          setKeepCredentialRefs(true)
          loadMachine(chooseMachine(response.state, null))
          const preserved = response.preservedLocal === true ? t('importPreservedLocal') : ''
          const backup = typeof response.backupDir === 'string' && response.backupDir.length > 0
            ? ` · ${t('importBackup', { path: response.backupDir })}`
            : ''
          setNotice(`${t('importSuccess', { count: response.machineCount })}${preserved}${backup}`)
        } catch (cause) {
          setImportError(String(cause?.message ?? cause))
        } finally {
          setImportBusy(false)
        }
      }

      const onSaveMissingCredential = async (ref, value) => {
        try {
          const response = await apiPost('/credentials/set', { ref, value })
          setState(response.state)
          setMissingDialog(prev => {
            if (prev === null) return null
            const refs = prev.refs.filter(item => item !== ref)
            return refs.length > 0 ? { ...prev, refs } : null
          })
          setNotice(t('missingCredSaved'))
          return null
        } catch (cause) {
          return String(cause?.message ?? cause)
        }
      }

      const onChangeField = (key, value) => {
        setDraft(prev => prev === null ? prev : { ...prev, [key]: value })
        setDirty(true)
        if (error !== null) setError(null)
        if (notice !== null) setNotice(null)
      }

      const onChangeTags = value => {
        setTagsText(value)
        setDirty(true)
        if (error !== null) setError(null)
        if (notice !== null) setNotice(null)
      }

      const onChangeCustom = rows => {
        setDraft(prev => prev === null ? prev : { ...prev, custom: rows })
        setDirty(true)
        if (error !== null) setError(null)
        if (notice !== null) setNotice(null)
      }

      const onChangeService = (key, value) => {
        setServiceDraft(prev => prev === null ? prev : { ...prev, [key]: value })
        setDirty(true)
        if (error !== null) setError(null)
        if (notice !== null) setNotice(null)
      }

      const onChangeServiceCustom = rows => {
        setServiceDraft(prev => prev === null ? prev : { ...prev, custom: rows })
        setDirty(true)
        if (error !== null) setError(null)
        if (notice !== null) setNotice(null)
      }

      const toggleExpanded = id => {
        setExpanded(prev => ({ ...prev, [id]: prev[id] !== true }))
      }

      const openService = (machine, service) => {
        if (machine === null || machine === undefined || typeof machine.id !== 'string' || machine.id.length === 0) {
          setError(t('serviceMachineFirst'))
          setNotice(null)
          return
        }
        if (!confirmDiscard()) return
        setError(null)
        setNotice(null)
        const persisted = service !== null && service !== undefined && typeof service.id === 'string' && service.id.length > 0
          ? (Array.isArray(machine.services) ? machine.services : []).find(item => item.id === service.id) ?? service
          : service
        loadMachine(machine)
        setServiceContext({ machineId: machine.id, serviceId: persisted?.id ?? null })
        setServiceDraft(persisted ? normalizeServiceDraft(persisted) : emptyService())
        setServiceConfirmDelete(false)
        setExpanded(prev => prev[machine.id] === true ? prev : { ...prev, [machine.id]: true })
      }

      const closeService = () => {
        if (!confirmDiscard()) return
        setError(null)
        setNotice(null)
        const machineId = serviceContext?.machineId ?? selectedId
        const machine = (state?.machines ?? []).find(item => item.id === machineId) ?? chooseMachine(state, selectedId)
        setServiceContext(null)
        setServiceDraft(null)
        setServiceConfirmDelete(false)
        loadMachine(machine)
      }

      const onOpenServiceFromMachine = service => {
        const target = (state?.machines ?? []).find(item => item.id === draft?.id)
        if (target === undefined) {
          setError(t('serviceMachineFirst'))
          setNotice(null)
          return
        }
        openService(target, service)
      }

      const onAddService = machineArg => {
        let target = machineArg
        if (target === undefined || target === null) {
          if (isNew === true || draft === null || typeof draft.id !== 'string' || draft.id.length === 0) {
            setError(t('serviceMachineFirst'))
            setNotice(null)
            return
          }
          target = (state?.machines ?? []).find(item => item.id === draft.id)
        }
        if (target === undefined || target === null) {
          setError(t('serviceMachineFirst'))
          setNotice(null)
          return
        }
        openService(target, null)
      }

      const onSaveService = async () => {
        if (serviceDraft === null || serviceContext === null) return
        if (typeof serviceDraft.name !== 'string' || serviceDraft.name.trim().length === 0) {
          setError(t('serviceNameRequired'))
          setNotice(null)
          return
        }
        setBusy(true)
        setError(null)
        setNotice(null)
        try {
          const response = await apiPost('/service/save', {
            machineId: serviceContext.machineId,
            service: clone(serviceDraft),
          })
          setState(response.state)
          const machine = (response.state?.machines ?? []).find(item => item.id === serviceContext.machineId) ?? response.machine
          loadMachine(machine)
          setServiceContext(prev => prev === null ? prev : { ...prev, serviceId: response.service?.id ?? prev.serviceId })
          setServiceDraft(normalizeServiceDraft(response.service))
          setServiceConfirmDelete(false)
          setDirty(false)
          setNotice(t('saved'))
        } catch (cause) {
          setError(`${t('errorSave')}：${String(cause?.message ?? cause)}`)
        } finally {
          setBusy(false)
        }
      }

      const onDeleteService = async () => {
        if (serviceContext === null || !serviceContext.serviceId) return
        setBusy(true)
        setError(null)
        setNotice(null)
        try {
          const response = await apiPost('/service/delete', {
            machineId: serviceContext.machineId,
            serviceId: serviceContext.serviceId,
          })
          setState(response.state)
          const machine = (response.state?.machines ?? []).find(item => item.id === serviceContext.machineId) ?? chooseMachine(response.state)
          setServiceContext(null)
          setServiceDraft(null)
          setServiceConfirmDelete(false)
          loadMachine(machine)
          setNotice(t('deleted'))
        } catch (cause) {
          setError(`${t('errorDelete')}：${String(cause?.message ?? cause)}`)
        } finally {
          setBusy(false)
        }
      }

      const onFillCurrent = async () => {
        if (draft === null || busy === true || detecting === true || starting !== null) return
        setDetecting(true)
        setError(null)
        setNotice(null)
        try {
          const detection = await apiGet('/detect')
          const facts = detection.facts ?? {}
          setDraft(prev => prev === null ? prev : mergeDetectedFacts(prev, facts))
          setDirty(true)
          setNotice(t('detectedNotice'))
        } catch (cause) {
          setError(`${t('detectFailed')}：${String(cause?.message ?? cause)}`)
        } finally {
          setDetecting(false)
        }
      }

      const onStartCredential = async rawRef => {
        const ref = typeof rawRef === 'string' ? rawRef.trim() : ''
        const requestId = credentialLookupRef.current + 1
        credentialLookupRef.current = requestId
        setCredentialConfirm(null)
        setError(null)
        setNotice(null)
        const value = await fetchCredentialValue(ref)
        if (credentialLookupRef.current !== requestId) return
        setCredentialSecret(value)
        setCredentialTarget(ref)
      }

      const onCancelCredential = () => {
        credentialLookupRef.current += 1
        setCredentialTarget(null)
        setCredentialSecret('')
      }

      const onSaveCredential = async ref => {
        const value = credentialSecret
        if (value.trim().length === 0) return
        setCredentialBusy(true)
        setError(null)
        setNotice(null)
        try {
          const payloadResponse = await apiPost('/credentials/set', { ref, value })
          setState(payloadResponse.state)
          setCredentialTarget(null)
          setCredentialSecret('')
          setCredentialConfirm(null)
          setNotice(t('credentialSaved'))
        } catch (cause) {
          setError(`${t('errorCredential')}：${String(cause?.message ?? cause)}`)
        } finally {
          setCredentialBusy(false)
        }
      }

      const onUnsetCredential = async ref => {
        setCredentialBusy(true)
        setError(null)
        setNotice(null)
        try {
          const payloadResponse = await apiPost('/credentials/unset', { ref })
          setState(payloadResponse.state)
          setCredentialTarget(null)
          setCredentialSecret('')
          setCredentialConfirm(null)
          setNotice(t('credentialCleared'))
        } catch (cause) {
          setError(`${t('errorCredential')}：${String(cause?.message ?? cause)}`)
        } finally {
          setCredentialBusy(false)
        }
      }

      const onRequestClearCredential = ref => {
        setCredentialConfirm(ref)
        setError(null)
        setNotice(null)
      }

      const onCancelClearCredential = () => {
        setCredentialConfirm(null)
      }

      const onCheckKeyPath = async raw => {
        const clean = typeof raw === 'string' ? raw.trim() : ''
        if (clean.length === 0) return
        try {
          const payload = await apiGet(`/local/key-status?path=${encodeURIComponent(clean)}`)
          if (payload?.status !== undefined && payload?.status !== null) {
            setKeyStatusExtra(prev => ({ ...prev, [clean]: payload.status }))
          }
        } catch {
          /* 校验失败不打断编辑，保存后仍有服务端状态 */
        }
      }

      const applyKeyPath = async (index, path, knownStatus) => {
        const clean = typeof path === 'string' ? path.trim() : ''
        if (clean.length === 0) return
        let status = knownStatus
        if (status === undefined || status === null) {
          try {
            const payload = await apiGet(`/local/key-status?path=${encodeURIComponent(clean)}`)
            status = payload.status
          } catch {
            status = { ok: true }
          }
        }
        if (status !== undefined && status !== null) setKeyStatusExtra(prev => ({ ...prev, [clean]: status }))
        setDraft(prev => {
          if (prev === null) return prev
          const rows = Array.isArray(prev.access) ? prev.access : []
          return {
            ...prev,
            access: rows.map((row, at) => at === index
              ? { ...(row ?? {}), authType: 'privateKey', keyPath: clean }
              : row),
          }
        })
        setDirty(true)
        setKeyPicker(null)
        if (error !== null) setError(null)
        if (notice !== null) setNotice(null)
      }

      const onOpenKeyPicker = async index => {
        const row = Array.isArray(draft?.access) ? draft.access[index] : undefined
        const current = typeof row?.keyPath === 'string' ? row.keyPath : ''
        setKeyPicker({ index, current, keys: [], busy: false, error: null })
        const keys = await fetchLocalSshKeys()
        setKeyPicker(prev => prev === null ? prev : { ...prev, keys })
      }

      const onChooseKeyPath = path => {
        if (keyPicker === null) return
        applyKeyPath(keyPicker.index, path).catch(() => {})
      }

      const onBrowseKeyFile = async () => {
        if (keyPicker === null || keyPicker.busy === true) return
        const index = keyPicker.index
        setKeyPicker(prev => prev === null ? prev : { ...prev, busy: true, error: null })
        try {
          const payload = await apiPost('/local/key-pick', {})
          if (payload.cancelled === true) {
            setKeyPicker(prev => prev === null ? prev : { ...prev, busy: false })
            return
          }
          await applyKeyPath(index, payload.path, payload.status)
        } catch (cause) {
          setKeyPicker(prev => prev === null ? prev : { ...prev, busy: false, error: `${t('keyPickBrowseFailed')}：${String(cause?.message ?? cause)}` })
        }
      }

      const onSave = async () => {
        if (draft === null) return
        if (draft.name.trim().length === 0) {
          setError(t('nameRequired'))
          setNotice(null)
          return
        }
        const payload = clone(draft)
        payload.tags = tagsText.split(/[,，]/u).map(item => item.trim()).filter(item => item.length > 0)
        payload.access = Array.isArray(payload.access) ? payload.access.map(cleanAccessRowForSave) : []
        setBusy(true)
        setError(null)
        setNotice(null)
        try {
          const payloadResponse = await apiPost('/save', { machine: payload })
          setState(payloadResponse.state)
          loadMachine(payloadResponse.machine)
          setDirty(false)
          setNotice(t('saved'))
        } catch (cause) {
          setError(`${t('errorSave')}：${String(cause?.message ?? cause)}`)
        } finally {
          setBusy(false)
        }
      }

      const onDelete = async () => {
        if (draft?.id === undefined || draft.id === '') return
        setBusy(true)
        setError(null)
        setNotice(null)
        try {
          const payloadResponse = await apiPost('/delete', { id: draft.id })
          setState(payloadResponse.state)
          loadMachine(chooseMachine(payloadResponse.state))
          setNotice(t('deleted'))
        } catch (cause) {
          setError(`${t('errorDelete')}：${String(cause?.message ?? cause)}`)
        } finally {
          setBusy(false)
        }
      }

      const onRefresh = () => {
        if (!confirmDiscard()) return
        setServiceContext(null)
        setServiceDraft(null)
        setServiceConfirmDelete(false)
        refresh(selectedId ?? draft?.id).catch(() => {})
      }

      const storedMachines = state?.machines ?? []
      const storedById = new Map(storedMachines.map(machine => [machine.id, machine]))
      const machines = localOrder === null
        ? storedMachines
        : localOrder.map(id => storedById.get(id)).filter(machine => machine !== undefined)
      const currentMachineId = state?.currentMachineId ?? null
      const landropReceiveOn = state?.landrop?.enabled === true
      const draftMissingRefs = collectMissingCredentialRefs(draft, state)
      const draftMissingKeyPaths = missingKeyPathRows(draft, effectiveKeyStatus)
      const fabCount = draftMissingRefs.length + draftMissingKeyPaths.length
      const fabLabel = draftMissingRefs.length > 0 && draftMissingKeyPaths.length > 0
        ? t('missingCredFabAll', { count: fabCount })
        : draftMissingKeyPaths.length > 0
          ? t('missingKeyPathFab', { count: draftMissingKeyPaths.length })
          : t('missingCredFab', { count: draftMissingRefs.length })

      let editor
      if (serviceContext !== null && serviceDraft !== null) {
        const machineForService = (state?.machines ?? []).find(item => item.id === serviceContext.machineId)
          ?? (draft !== null && draft.id === serviceContext.machineId ? draft : null)
        editor = h(ServiceEditor, {
          service: serviceDraft,
          machine: machineForService,
          t,
          state,
          busy: busy === true,
          isNew: serviceContext.serviceId === null || serviceContext.serviceId === '',
          confirmDelete: serviceConfirmDelete,
          onChange: onChangeService,
          onChangeCustom: onChangeServiceCustom,
          onSave: onSaveService,
          onDelete: onDeleteService,
          onRequestDelete: () => setServiceConfirmDelete(true),
          onCancelDelete: () => setServiceConfirmDelete(false),
          onBack: closeService,
          credentialTarget,
          credentialSecret,
          credentialBusy,
          credentialConfirm,
          onStartCredential,
          onCancelCredential,
          onChangeCredentialSecret: setCredentialSecret,
          onSaveCredential,
          onRequestClearCredential,
          onConfirmClearCredential: onUnsetCredential,
          onCancelClearCredential,
        })
      } else if (draft === null) {
        editor = h('div', { className: 'mc-empty-state' }, loading === true
          ? h('span', { children: t('loading') })
          : loadFailed === true
            ? [
                h('strong', { key: 'title', children: t('errorLoad') }),
                h('button', { key: 'retry', type: 'button', className: 'mc-btn primary', onClick: () => refresh(), children: t('retry') }),
              ]
            : [
                h('strong', { key: 'title', children: machines.length === 0 ? t('emptyTitle') : t('selectHint') }),
                machines.length === 0 ? h('span', { key: 'body', children: t('emptyBody') }) : null,
                machines.length === 0
                  ? h('div', { key: 'actions', className: 'mc-empty-actions' }, [
                      h('button', {
                        key: 'init-local',
                        type: 'button',
                        className: 'mc-btn primary',
                        disabled: busy === true || detecting === true || starting !== null,
                        onClick: onInitLocal,
                        children: starting === 'init' ? t('initLocalBusy') : t('initLocal'),
                      }),
                    ])
                  : null,
              ])
      } else {
        editor = h(MachineEditor, {
          draft,
          tagsText,
          t,
          state: state === null ? state : { ...state, keyStatus: effectiveKeyStatus },
          busy: busy === true || detecting === true,
          isNew,
          confirmDelete,
          onChangeField,
          onChangeTags,
          onChangeCustom,
          onSave,
          onDelete,
          onRequestDelete: () => setConfirmDelete(true),
          onCancelDelete: () => setConfirmDelete(false),
          onCancelNew,
          onFillCurrent,
          credentialTarget,
          credentialSecret,
          credentialBusy,
          credentialConfirm,
          onStartCredential,
          onCancelCredential,
          onChangeCredentialSecret: setCredentialSecret,
          onSaveCredential,
          onRequestClearCredential,
          onConfirmClearCredential: onUnsetCredential,
          onCancelClearCredential,
          onOpenService: onOpenServiceFromMachine,
          onAddService: () => onAddService(),
          onPickKeyPath: onOpenKeyPicker,
          onCheckKeyPath,
          onInitLocal,
          onUpdateLocal,
          onInitRemote: () => beginRemote('init'),
          onUpdateRemote: () => beginRemote('update'),
          starting,
          localActionsDisabled: busy === true || detecting === true || starting !== null || loadFailed === true,
          updateDisabled: busy === true || detecting === true || starting !== null || loadFailed === true || currentMachineId === null,
          remoteUpdateDisabled: isNew === true || draft === null || draft.id === '',
          updateTitle: currentMachineId === null ? t('updateNeedsLocal') : t('updateLocal'),
        })
      }

      const persistOrder = async desired => {
        setError(null)
        setNotice(null)
        try {
          const response = await apiPost('/reorder', { ids: desired })
          if (response?.state && typeof response.state === 'object') setState(response.state)
        } catch (cause) {
          setSettle(null)
          setError(`${t('errorReorder')}：${String(cause?.message ?? cause)}`)
        } finally {
          reorderPendingRef.current = false
          setLocalOrder(null)
        }
      }

      const moveByKeyboard = (machineId, direction) => {
        if (busy === true || detecting === true || starting !== null || loadFailed === true) return
        if (dragRef.current !== null || reorderPendingRef.current === true) return
        const ids = machines.map(machine => machine.id)
        const from = ids.indexOf(machineId)
        if (from < 0) return
        const to = direction === 'up' ? from - 1 : from + 1
        if (to < 0 || to >= ids.length) return
        const desired = moveInOrder(ids, from, to)
        reorderPendingRef.current = true
        setSettle(null)
        setLocalOrder(desired)
        void persistOrder(desired)
      }

      // 左侧机器列表的拖动排序（指针事件，与 workspace-manager / run-deck 的按钮拖动一致）：
      // 被拖机器连同展开的服务一起跟指针走，其余机器用 previewOffsets 带过渡让位，
      // 松手后先按落点重排并做 FLIP 落位动画，再把新顺序写回宿主。
      const beginDrag = (event, index) => {
        if (busy === true || detecting === true || starting !== null || loadFailed === true) return
        if (dragRef.current !== null || reorderPendingRef.current === true) return
        if (event.pointerType === 'mouse' && event.button !== 0) return
        const list = listPaneRef.current
        if (!list) return
        const nodes = Array.from(list.querySelectorAll('[data-mc-machine-id]'))
        if (nodes.length === 0 || nodes.length !== machines.length) return

        // 上一次落位动画可能还在平移某一行；测量前先清掉，避免带 transform 的矩形把几何算歪。
        if (settle !== null) {
          const settlingNode = nodes.find(node => node.getAttribute('data-mc-machine-id') === settle.id)
          if (settlingNode) {
            settlingNode.style.transition = 'none'
            settlingNode.style.transform = ''
            void settlingNode.getBoundingClientRect()
            settlingNode.style.transition = ''
          }
        }
        const listRect = list.getBoundingClientRect()
        const rects = nodes.map(node => node.getBoundingClientRect())
        const heights = rects.map(rect => rect.height)
        const tops = rects.map(rect => rect.top - listRect.top + list.scrollTop)
        const gap = heights.length > 1 ? Math.max(0, (tops[1] ?? 0) - (tops[0] ?? 0) - (heights[0] ?? 0)) : 0
        const top = tops[index] ?? 0
        const height = heights[index] ?? 0
        const lastTop = tops[heights.length - 1] ?? 0
        const lastHeight = heights[heights.length - 1] ?? 0
        const startY = event.clientY - listRect.top + list.scrollTop
        const grip = event.currentTarget
        const pointerId = event.pointerId
        const previousUserSelect = document.body.style.userSelect
        const previousCursor = document.body.style.cursor

        event.preventDefault()
        try {
          grip.setPointerCapture(pointerId)
        } catch {
          /* 拿不到指针捕获时，window 上的监听仍然能收到 move/up */
        }

        pointerY.current = event.clientY
        const initial = {
          id: machines[index].id,
          from: index,
          pointerId,
          startY,
          dy: 0,
          to: index,
          offsets: previewOffsets(heights, gap, index, index),
          heights,
          gap,
          min: -top,
          // +1px：指针贴到底时被拖行中心会和最后一行的中心打平，严格小于判断会差一格。
          max: lastTop + lastHeight - (top + height) + 1,
        }
        dragRef.current = initial
        if (settleTimer.current !== undefined) clearTimeout(settleTimer.current)
        settleTimer.current = undefined
        setSettle(null)
        setLocalOrder(null)
        setDrag(initial)
        document.body.style.userSelect = 'none'
        document.body.style.cursor = 'grabbing'

        let frame
        const cleanup = () => {
          stopDragRef.current = null
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          window.removeEventListener('pointercancel', onCancel)
          window.removeEventListener('keydown', onKeyDown)
          if (frame !== undefined) cancelAnimationFrame(frame)
          frame = undefined
          document.body.style.userSelect = previousUserSelect
          document.body.style.cursor = previousCursor
          try {
            grip.releasePointerCapture(pointerId)
          } catch {
            /* 指针捕获可能已经释放 */
          }
        }

        const syncDrag = () => {
          const current = dragRef.current
          if (!current) return
          const box = listPaneRef.current
          if (!box) return
          const boxRect = box.getBoundingClientRect()
          const contentY = pointerY.current - boxRect.top + box.scrollTop
          const dy = Math.min(current.max, Math.max(current.min, contentY - current.startY))
          const to = dropIndexFor(current.heights, current.gap, current.from, dy)
          if (dy === current.dy && to === current.to) return
          const next = {
            ...current,
            dy,
            to,
            offsets: to === current.to
              ? current.offsets
              : previewOffsets(current.heights, current.gap, current.from, to),
          }
          dragRef.current = next
          setDrag(next)
        }

        const tick = () => {
          frame = undefined
          if (!dragRef.current) return
          const box = listPaneRef.current
          if (box) {
            const rect = box.getBoundingClientRect()
            const speed = 10
            if (pointerY.current < rect.top + 26) {
              box.scrollTop = Math.max(0, box.scrollTop - speed)
            } else if (pointerY.current > rect.bottom - 26) {
              const max = Math.max(0, box.scrollHeight - box.clientHeight)
              box.scrollTop = Math.min(max, box.scrollTop + speed)
            }
            syncDrag()
          }
          frame = requestAnimationFrame(tick)
        }

        const onMove = moveEvent => {
          const current = dragRef.current
          if (!current || moveEvent.pointerId !== current.pointerId) return
          pointerY.current = moveEvent.clientY
          if (moveEvent.cancelable) moveEvent.preventDefault()
          syncDrag()
        }

        const finish = commit => {
          const current = dragRef.current
          if (!current) return
          cleanup()
          dragRef.current = null
          // 松手这一刻再按最新指针位置算一次落点，不信任上一帧渲染的状态。
          let dy = current.dy
          let to = current.to
          const box = listPaneRef.current
          if (commit && box) {
            const boxRect = box.getBoundingClientRect()
            const contentY = pointerY.current - boxRect.top + box.scrollTop
            dy = Math.min(current.max, Math.max(current.min, contentY - current.startY))
            to = dropIndexFor(current.heights, current.gap, current.from, dy)
          }
          setDrag(null)
          if (!commit || to === current.from) return

          const desired = moveInOrder(machines.map(machine => machine.id), current.from, to)
          const offsets = previewOffsets(current.heights, current.gap, current.from, to)
          // 先把新顺序落到本地并重排 DOM，再补偿被拖行的布局跳变，下一帧把补偿滑回 0（FLIP）。
          reorderPendingRef.current = true
          setLocalOrder(desired)
          setSettle({ id: current.id, dy: dy - (offsets[current.from] ?? 0) })
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              setSettle(value => (value === null ? value : { ...value, dy: 0 }))
            })
          })
          if (settleTimer.current !== undefined) clearTimeout(settleTimer.current)
          settleTimer.current = setTimeout(() => setSettle(null), 240)
          void persistOrder(desired)
        }

        const onUp = upEvent => {
          const current = dragRef.current
          if (!current || upEvent.pointerId !== current.pointerId) return
          pointerY.current = upEvent.clientY
          finish(true)
        }

        const onCancel = () => finish(false)

        const onKeyDown = keyEvent => {
          if (keyEvent.key !== 'Escape') return
          keyEvent.preventDefault()
          finish(false)
        }

        stopDragRef.current = () => finish(false)
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onCancel)
        window.addEventListener('keydown', onKeyDown)
        frame = requestAnimationFrame(tick)
      }

      return h('div', { className: 'mc-panel' }, [
        h('style', { key: 'style', children: STYLE }),
        h('div', { key: 'head', className: 'mc-head' }, [
          h('h2', { key: 'title', children: t('title') }),
          h('span', { key: 'subtitle', children: t('subtitle') }),
          h('div', { key: 'head-actions', className: 'mc-head-actions' }, [
            view === 'machines'
              ? h('button', {
                  key: 'refresh',
                  type: 'button',
                  className: 'mc-btn',
                  disabled: loading === true || busy === true || detecting === true || starting !== null,
                  onClick: onRefresh,
                  children: [h(ActionIcon, { key: 'icon', name: 'refresh' }), h('span', { key: 'label', children: t('refresh') })],
                })
              : null,
            h('button', {
              key: 'settings',
              type: 'button',
              className: 'mc-btn',
              onClick: () => setView(current => current === 'settings' ? 'machines' : 'settings'),
              children: [h(ActionIcon, { key: 'icon', name: 'settings' }), h('span', { key: 'label', children: view === 'settings' ? t('settingsBack') : t('settingsOpen') })],
            }),
          ]),
        ]),

        view === 'settings'
          ? h('div', { key: 'settings-view', className: 'mc-settings-wrap' }, h(SettingsView, {
              t,
              localeCode,
              onBack: () => setView('machines'),
            }))
          : h(React.Fragment, { key: 'machines-view' }, [
    state !== null && typeof state.currentHostname === 'string' && state.currentHostname.length > 0
              ? h('div', { key: 'current', className: `mc-status mc-current-status${state.ambiguousCurrent === true ? ' warn' : ''}` }, [
                  h('span', { key: 'host', children: t('currentHost', { hostname: state.currentHostname }) }),
                  state.platform === 'win32'
                    ? h('button', {
                        key: 'windows-aux',
                        type: 'button',
                        className: 'mc-btn mc-windows-aux-btn',
                        title: t('windowsAuxButton'),
                        onClick: () => setWindowsAuxOpen(true),
                        children: [h(WindowsLogoIcon, { key: 'logo', size: 13 }), h('span', { key: 'label', children: t('windowsAuxButton') })],
                      })
                    : null,
                  state.ambiguousCurrent === true
                    ? h('span', { key: 'amb', children: ` · ${t('ambiguousCurrent', { hostname: state.currentHostname })}` })
                    : state.currentMachineId === null
                      ? h('span', { key: 'none', children: ` · ${t('currentNotRegistered', { hostname: state.currentHostname })}` })
                      : null,
                ])
              : null,

            error === null || error === undefined
              ? null
              : h('div', { key: 'error', className: 'mc-status error', role: 'alert', children: error }),
            notice === null || notice === undefined
              ? null
              : h('div', { key: 'notice', className: 'mc-status ok', role: 'status', children: notice }),

            h('div', { key: 'body', className: 'mc-body' }, [
              h('aside', { key: 'list', className: 'mc-list-pane', ref: listPaneRef }, [
                h('div', { key: 'transfer-actions', className: 'mc-list-top-actions' }, [
                  h('div', { key: 'io-row', className: 'mc-list-action-row' }, [
                    h('button', {
                      key: 'export',
                      type: 'button',
                      className: 'mc-btn',
                      disabled: exportBusy === true || importBusy === true || loadFailed === true,
                      onClick: onExport,
                      children: [h(ActionIcon, { key: 'icon', name: 'export' }), h('span', { key: 'label', children: t('exportButton') })],
                    }),
                    h('button', {
                      key: 'import',
                      type: 'button',
                      className: 'mc-btn',
                      disabled: exportBusy === true || importBusy === true || loadFailed === true,
                      onClick: onTriggerImport,
                      children: [h(ActionIcon, { key: 'icon', name: 'import' }), h('span', { key: 'label', children: t('importButton') })],
                    }),
                  ]),
                  h('div', { key: 'landrop-row', className: 'mc-list-action-row' }, [
                    h('button', {
                      key: 'landrop',
                      type: 'button',
                      className: 'mc-btn',
                      disabled: exportBusy === true || importBusy === true || loadFailed === true,
                      onClick: () => {
                        setError(null)
                        setNotice(null)
                        setLanDropOpen(true)
                      },
                      children: [h(ActionIcon, { key: 'icon', name: 'landrop' }), h('span', { key: 'label', children: t('landropButton') })],
                    }),
                    h('button', {
                      key: 'landrop-receive',
                      type: 'button',
                      className: 'mc-btn',
                      disabled: exportBusy === true || importBusy === true || loadFailed === true,
                      onClick: () => {
                        setError(null)
                        setNotice(null)
                        setLanDropReceiveOpen(true)
                      },
                      children: [
                        h(ActionIcon, { key: 'icon', name: 'receive' }),
                        h('span', { key: 'label', children: t('landropReceiveButton') }),
                        h('span', {
                          key: 'dot',
                          className: `mc-landrop-dot ${landropReceiveOn ? 'on' : 'off'}`,
                          title: landropReceiveOn ? t('landropListeningOk') : t('landropListeningOff'),
                          'aria-hidden': true,
                        }),
                      ],
                    }),
                  ]),
                  h('input', {
                    key: 'import-file',
                    type: 'file',
                    accept: '.json,application/json',
                    ref: fileInputRef,
                    style: { display: 'none' },
                    onChange: onPickImportFile,
                  }),
                ]),
                h('div', { key: 'list-head', className: 'mc-list-head' }, [
                  h('span', { key: 'label', children: t('machines') }),
                  h('div', { key: 'actions', className: 'mc-list-actions' }, [
                    h('button', {
                      key: 'add',
                      type: 'button',
                      className: 'mc-btn',
                      disabled: busy === true || detecting === true || starting !== null || loadFailed === true,
                      onClick: onAdd,
                      children: [h(ActionIcon, { key: 'icon', name: 'add' }), h('span', { key: 'label', children: t('add') })],
                    }),
                  ]),
                ]),
                isNew === true
                  ? h('button', {
                      key: 'new-placeholder',
                      type: 'button',
                      className: 'mc-machine-row selected mc-new-placeholder',
                      'aria-current': 'true',
                      onClick: () => {},
                    }, [
                      h('span', { key: 'name', className: 'mc-machine-name' }, [
                        h('span', {
                          key: 'text',
                          className: 'mc-machine-label',
                          title: draft?.name?.trim() ? draft.name : t('newPlaceholder'),
                          children: draft?.name?.trim() ? draft.name : t('newPlaceholder'),
                        }),
                      ]),
                      h('span', { key: 'host', className: 'mc-machine-host', children: t('newPlaceholderHint') }),
                    ])
                  : null,
                machines.length === 0
                  ? (isNew === true
                      ? null
                      : h('div', { key: 'empty-list', className: 'mc-empty-list', children: loading === true ? t('loading') : t('emptyList') }))
                  : machines.map((machine, index) => {
                      const machineServices = Array.isArray(machine.services) ? machine.services : []
                      const isExpanded = expanded[machine.id] === true
                      const dragging = drag !== null && drag.id === machine.id
                      const settling = settle !== null && settle.id === machine.id
                      const transform = dragging
                        ? `translateY(${drag.dy}px)`
                        : drag !== null
                          ? `translateY(${drag.offsets[index] ?? 0}px)`
                          : settling
                            ? `translateY(${settle.dy}px)`
                            : null
                      const itemClass = [
                        'mc-tree-item',
                        dragging ? 'mc-tree-itemDragging' : '',
                        drag !== null && !dragging ? 'mc-tree-itemShift' : '',
                        settling ? 'mc-tree-itemSettle' : '',
                      ].filter(Boolean).join(' ')
                      return h('div', {
                        key: machine.id,
                        className: itemClass,
                        'data-mc-machine-id': machine.id,
                        style: transform === null ? undefined : { transform },
                      }, [
                        h('div', { key: 'row', className: 'mc-tree-row' }, [
                          h('button', {
                            key: 'grip',
                            type: 'button',
                            className: 'mc-drag-grip',
                            title: t('dragSort'),
                            'aria-label': t('dragSort'),
                            onPointerDown: event => beginDrag(event, index),
                            onKeyDown: event => {
                              if (dragRef.current !== null) return
                              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
                              event.preventDefault()
                              moveByKeyboard(machine.id, event.key === 'ArrowUp' ? 'up' : 'down')
                            },
                          }, [h(ActionIcon, { key: 'icon', name: 'grip' })]),
                          h('button', {
                            key: 'toggle',
                            type: 'button',
                            className: 'mc-tree-toggle',
                            'aria-expanded': isExpanded ? 'true' : 'false',
                            'aria-label': t('sectionServices'),
                            title: t('sectionServices'),
                            onClick: () => toggleExpanded(machine.id),
                            children: isExpanded ? '▾' : '▸',
                          }),
                          h('button', {
                            key: 'machine',
                            type: 'button',
                            className: `mc-machine-row${selectedId === machine.id ? ' selected' : ''}`,
                            'aria-pressed': selectedId === machine.id ? 'true' : 'false',
                            onClick: () => onSelect(machine),
                          }, [
                            h('span', { key: 'name', className: 'mc-machine-name' }, [
                              h('span', { key: 'text', className: 'mc-machine-label', title: machine.name, children: machine.name }),
                              currentMachineId === machine.id
                                ? h('span', { key: 'badge', className: 'mc-badge', children: t('currentBadge') })
                                : null,
                            ]),
                            h('span', {
                              key: 'host',
                              className: 'mc-machine-host',
                              children: machine.hostname && machine.hostname.trim().length > 0 ? machine.hostname : t('noHostname'),
                            }),
                          ]),
                        ]),
                        isExpanded
                          ? h('div', { key: 'children', className: 'mc-service-children' }, machineServices.length === 0
                              ? [
                                  h('div', { key: 'empty-row', className: 'mc-service-empty-row' }, [
                                    h('span', { key: 'empty', className: 'mc-service-child-empty', children: t('serviceEmpty') }),
                                    h('button', {
                                      key: 'add-service',
                                      type: 'button',
                                      className: 'mc-btn accent mc-tree-add',
                                      onClick: () => openService(machine, null),
                                      children: `+ ${t('serviceAdd')}`,
                                    }),
                                  ]),
                                ]
                              : [
                                  ...machineServices.map(service => h('button', {
                                    key: service.id || service.name,
                                    type: 'button',
                                    className: `mc-service-child${serviceContext !== null && serviceContext.serviceId === service.id ? ' selected' : ''}`,
                                    title: service.name,
                                    onClick: () => openService(machine, service),
                                  }, [
                                    h('span', { key: 'name', className: 'mc-service-child-name', children: service.name }),
                                    typeof service.port === 'string' && service.port.trim().length > 0
                                      ? h('span', { key: 'port', className: 'mc-service-child-port', children: service.port })
                                      : null,
                                  ])),
                                  h('button', {
                                    key: 'add-service',
                                    type: 'button',
                                    className: 'mc-btn accent mc-tree-add',
                                    onClick: () => openService(machine, null),
                                    children: `+ ${t('serviceAdd')}`,
                                  }),
                                ])
                          : null,
                      ])
                    }),
                state?.dataFile
                  ? h('div', { key: 'data-file', className: 'mc-data-file', title: state.dataFile, children: t('dataFile', { path: state.dataFile }) })
                  : null,
              ]),
              h('section', { key: 'editor', className: 'mc-editor-pane' }, editor),
          ]),
        ]),
        credentialTarget === null ? null : h(CredentialEditModal, {
          key: 'credential-modal',
          ref: credentialTarget,
          t,
          configured: state?.authStatus?.[credentialTarget]?.configured === true,
          info: state?.authStatus?.[credentialTarget],
          credentialsAvailable: state?.credentialsAvailable,
          secret: credentialSecret,
          busy: credentialBusy === true,
          confirmClear: credentialConfirm === credentialTarget,
          error,
          onChangeSecret: setCredentialSecret,
          onSave: () => onSaveCredential(credentialTarget),
          onCancel: onCancelCredential,
          onRequestClear: () => onRequestClearCredential(credentialTarget),
          onConfirmClear: () => onUnsetCredential(credentialTarget),
          onCancelClear: onCancelClearCredential,
        }),
        remoteForm === null ? null : h(RemoteConnectionModal, {
          key: 'remote-modal',
          form: remoteForm,
          t,
          busy: starting !== null,
          onChange: onChangeRemoteField,
          onSubmit: onSubmitRemoteForm,
          onCancel: closeRemoteForm,
        }),
        missingDialog === null ? null : h(MissingCredentialsDialog, {
          key: 'missing-dialog',
          dialog: missingDialog,
          t,
          credentialsAvailable: state?.credentialsAvailable,
          onSave: onSaveMissingCredential,
          onClose: () => setMissingDialog(null),
          onPickKeyPath: index => {
            setMissingDialog(null)
            if (typeof onOpenKeyPicker === 'function') onOpenKeyPicker(index).catch(() => {})
          },
        }),
        keyPicker === null ? null : h(KeyPickerModal, {
          key: 'key-picker-modal',
          t,
          target: keyPicker,
          busy: keyPicker.busy === true,
          error: keyPicker.error,
          onChoose: onChooseKeyPath,
          onBrowse: onBrowseKeyFile,
          onCancel: () => { if (keyPicker.busy !== true) setKeyPicker(null) },
        }),
        lanDropOpen === true ? h(LandropModal, {
          key: 'landrop-modal',
          t,
          machines,
          onClose: () => {
            if (busy !== true) setLanDropOpen(false)
          },
        }) : null,
        lanDropReceiveOpen === true ? h(LandropReceiveModal, {
          key: 'landrop-receive-modal',
          t,
          onSummaryChange: next => {
            if (next === null || typeof next !== 'object') return
            setState(prev => prev === null ? prev : {
              ...prev,
              landrop: {
                enabled: next.enabled === true,
                listening: next.listening === true,
                listenError: next.listenError ?? '',
              },
            })
          },
          onClose: () => {
            if (busy !== true) setLanDropReceiveOpen(false)
          },
        }) : null,
        windowsAuxOpen === true ? h(WindowsAuxModal, {
          key: 'windows-aux-modal',
          t,
          onClose: () => setWindowsAuxOpen(false),
        }) : null,
        importDoc === null ? null : h(ImportPreviewModal, {
          key: 'import-modal',
          doc: importDoc,
          t,
          mode: importMode,
          onModeChange: setImportMode,
          keepCredentialRefs,
          onKeepChange: setKeepCredentialRefs,
          busy: importBusy,
          error: importError,
          onConfirm: onConfirmImport,
          onCancel: () => { if (importBusy !== true) { setImportDoc(null); setImportError(null) } },
        }),
        (draftMissingRefs.length > 0 || draftMissingKeyPaths.length > 0) && missingDialog === null
          ? h('button', {
              key: 'credential-fab',
              type: 'button',
              className: 'mc-credential-fab',
              title: t('missingCredTitle'),
              onClick: () => setMissingDialog({
                machineId: typeof draft?.id === 'string' ? draft.id : '',
                machineName: (typeof draft?.name === 'string' && draft.name.trim().length > 0) ? draft.name : t('noName'),
                refs: draftMissingRefs,
                keyPaths: draftMissingKeyPaths,
              }),
              children: fabLabel,
            })
          : null,
      ])
    }

    // ───────────────────────────── sidebar icon ─────────────────────────────

    function PanelIcon({ size = 18 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      }, [
        h('rect', { key: 'top', x: 4, y: 4, width: 16, height: 6.4, rx: 1.6 }),
        h('rect', { key: 'bottom', x: 4, y: 13.6, width: 16, height: 6.4, rx: 1.6 }),
        h('circle', { key: 'dot1', cx: 7.6, cy: 7.2, r: 0.8, fill: 'currentColor', stroke: 'none' }),
        h('circle', { key: 'dot2', cx: 7.6, cy: 16.8, r: 0.8, fill: 'currentColor', stroke: 'none' }),
        h('path', { key: 'line1', d: 'M11 7.2h5.5' }),
        h('path', { key: 'line2', d: 'M11 16.8h5.5' }),
      ])
    }

    // ───────────────────────────── plugin entry ─────────────────────────────

    function getClientService(ctx, name) {
      if (ctx !== null && typeof ctx === 'object' && typeof ctx.get === 'function') {
        const value = ctx.get(name)
        if (value !== undefined) return value
      }
      return ctx !== null && typeof ctx === 'object' ? ctx[name] : undefined
    }

    function localeCodeOf(ctx) {
      const locale = getClientService(ctx, 'locale')
      try {
        const snapshot = typeof locale?.getLocale === 'function' ? locale.getLocale() : undefined
        if (typeof snapshot?.active === 'string' && snapshot.active.length > 0) return snapshot.active
        if (typeof snapshot?.id === 'string' && snapshot.id.length > 0) return snapshot.id
      } catch { /* ignore */ }
      return 'zh'
    }

    function openSessionWithRetry(ctx, sessionId, attempt = 0) {
      const uiWorkspace = getClientService(ctx, 'uiWorkspace')
      const sessions = getClientService(ctx, 'sessions')
      try {
        if (uiWorkspace !== undefined && typeof uiWorkspace.openSession === 'function') {
          const result = uiWorkspace.openSession(sessionId)
          if (result !== null && typeof result === 'object' && typeof result.catch === 'function') {
            result.catch(() => { if (attempt < 8) setTimeout(() => openSessionWithRetry(ctx, sessionId, attempt + 1), 400) })
          }
          return
        }
        if (sessions !== undefined && typeof sessions.open === 'function') {
          sessions.open(sessionId)
          const layout = getClientService(ctx, 'layout')
          layout?.selectPanel?.('conversation')
          return
        }
        throw new Error('no session opener')
      } catch {
        if (attempt < 8) {
          setTimeout(() => openSessionWithRetry(ctx, sessionId, attempt + 1), 400)
        } else {
          const logger = getClientService(ctx, 'logger') ?? ctx?.logger
          try { logger?.warn?.(`[machine-context] 会话 ${sessionId} 已创建但未能自动打开，请在默认工作区侧栏中查找`) } catch { /* ignore */ }
        }
      }
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'machine-context: dictionaries')
      const t = ctx.locale.bind(NS)

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 35,
        locale: NS,
        label: () => t('panel'),
      }, PanelIcon))

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: () => ({
          openSession: sessionId => openSessionWithRetry(ctx, sessionId),
          getLocaleCode: () => localeCodeOf(ctx),
        }),
      }, MachineContextPanel))

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: PANEL_ID,
        order: 50,
        locale: NS,
        label: () => t('panel'),
        inject: () => ({
          openPanel: () => {
            const layout = getClientService(ctx, 'layout')
            if (layout === null || typeof layout !== 'object' || typeof layout.selectPanel !== 'function') return false
            try {
              layout.selectPanel(PANEL_ID)
              return true
            } catch {
              return false
            }
          },
          getLocaleCode: () => localeCodeOf(ctx),
        }),
      }, MachineContextSettingsSection))

      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: PANEL_ID,
      }, PanelIcon))

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: `${NS}-landrop`,
        order: 220,
        label: 'dsh-machine-context landrop',
      }, () => h(LandropIncomingOverlay, { t: makeTranslate(t) })))

      return () => undefined
    }

    const module = {
      name: 'machine-context-client',
      inject: ['slots', 'locale'],
      apply,
      __test: { zh, en, emptyMachine, emptyService, normalizeDraft, normalizeServiceDraft, chooseMachine, mergeDetectedFacts, restTops, moveInOrder, dropIndexFor, previewOffsets, ActionIcon, WindowsLogoIcon, ToggleSwitch, SecretInput, MachineEditor, SettingsView, MachineContextSettingsSection, MachineContextPanel, RemoteConnectionModal, MissingCredentialsDialog, ImportPreviewModal, KeyPickerModal, LandropModal, LandropReceiveModal, LandropIncomingOverlay, WindowsAuxModal, windowsAuxPhaseText, collectMissingCredentialRefs, collectMissingKeyPaths, missingKeyPathRows, cleanAccessRowForSave, CredentialEditModal, CredentialRefInput, accessAuthTypeOf },
    }
    return module
  },
})
