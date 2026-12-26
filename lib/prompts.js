/**
 * dsh-machine-context — 初始化/更新的固定流程与可编辑策略区。
 *
 * - 固定流程（FIXED_INIT_FLOW / FIXED_UPDATE_FLOW）永远由插件提供，用户不可编辑；
 * - 策略区默认是中文 DEFAULT_POLICY_TEXT，用户可按语言保存覆盖版（prompts.json）；
 * - 非中文宿主：基础版/固定流程按需通过 AI 翻译（不落盘保存翻译版），
 *   用户编辑保存的覆盖版按语言原样保存。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { translateMarkdown } from './ai.js'
import { StoreError } from './store.js'

export const PROMPTS_VERSION = 1

export function promptsFileIn(dataDir) {
  return join(dataDir, 'prompts.json')
}

export const DEFAULT_POLICY_TEXT = `# 预设策略（可编辑）

## 存储设备与 SMR 叠瓦盘
- 机械检测只能得到硬盘型号与 media 提示（nvme / ssd / hdd），不能直接判断 SMR / CMR。
- 对每个尚未确认过的机械硬盘（尤其是 media 为 hdd 的盘）的型号，先用可用的联网搜索或抓取工具（如 web_search / web_fetch）查证该型号是 SMR（叠瓦）还是 CMR / 普通盘；没有联网工具时只使用你确定的知识，并明确说明不确定。禁止猜测。明确是 nvme / ssd 的盘不需要做 SMR/CMR 调研。
- 如果确认某块盘是 SMR 叠瓦盘：
  1. 把对应 storage 行的 media 设为 smr；
  2. 在该行 usage 里写入（可补充其他说明，但必须包含）：
     「SMR 叠瓦盘：仅作冷存储低频大块顺序写入；禁止写入小文件、构建产物、临时文件、缓存与频繁随机写入」
  3. 在机器 confirm_before 或 notes 里补一句：
     「SMR 盘（<挂载点> / <型号>）：写入前先询问用户；不要在盘上存放小文件或频繁随机写入的数据」
- 确认是普通机械盘或 SSD/NVMe 时保留对应的 media（hdd / ssd / nvme）；不要把「检测为 NVMe SSD，不涉及 SMR/CMR」这类重复说明写进每块盘的 usage，usage 主要写这块盘的实际用途；只有 SMR 或无法确认时才把调研结论写进 usage / notes。
- 无法确认时不得把 media 设为 smr，并在 notes 写明「硬盘 <型号> 是否 SMR 未确认，按保守方式处理」。

## 自定义字段
- 自定义字段（包括用户脚本采集的值与用户手填的值）与其他机器事实一样，只写检测或用户提供的内容，不要编造；结合字段的 key / label 理解其含义，必要时向用户确认。
`

const COMMON_SEGMENT_TEXT = `## 通用规则（所有模式共用）

- 通用原则：能由机械事实、旧记录或合理默认确定的内容由你直接决定并填好；不要向用户提问内部字段名、分类选项或「是否登记某字段」；不要编造检测或用户没有提供的事实；不要在给用户看的提问或选项里暴露内部字段名（如 notes / confirm_before / performance），用自然语言描述内容即可。
- 如果工作区记忆或旧记录里的说明与本固定流程冲突（例如要求逐字段向用户确认、role 变更必须交给用户确认、保存前必须再等一次确认），一律以本固定流程为准。
- 字段含义与归类规则（一条用户信息可以写入多个合适字段，由你自行归类，不要反问「写到哪个字段」）：
   - role：类型（个人机 / 笔记本 / 工作站 / 服务器 / NAS / 路由器 / 自定义）；purpose：角色和用途（这台机器在整个环境里承担的角色和主要用途）；performance：性能定位（主力 / 普通 / 弱机）；storage[].usage：单块存储用途；addresses：地址；access：协议 / 端口 / 用户名 / authType（认证方式：password=密码，凭据引用；privateKey=本机私钥文件，只记路径；alias=SSH 别名，走 ssh-agent）/ keyPath（私钥文件路径，如 ~/.ssh/id_ed25519；仅 privateKey 用）/ alias（~/.ssh/config 别名；仅 alias 用）/ authRef（DSH 凭据引用名；仅 password 用）；power：电源与唤醒；notes：长期注意事项与背景限制（如内存偏小、某硬件较弱、使用习惯）；forbidden：明确禁止的操作或路径；confirm_before：执行前需先征得用户同意的操作（如启动大内存虚拟机、写盘、删除、重启服务）；maintenance：启停、备份、更新等维护说明；custom：不属于以上字段的额外信息；tags：标签。
   - 服务（机器上可远程调用的服务）：每条服务有 name、kind、protocol、port、endpoint、description（这是什么服务）、usage（怎么调用、参数、示例）、notes、authMode（inherit=沿用机器登录凭据里的引用名；own=使用服务单独凭据；不确定可留空）、authRef（authMode=own 时的凭据引用名）、custom（服务自定义文字字段）。用户提到的常驻服务/远程调用按此归类，用 action="save_service" 加 machine 与 serviceData 逐个保存；不要编造未提到的服务。
   - notes：长期注意事项与背景限制（如内存偏小、某硬件较弱、使用习惯）；不要重复 purpose 里已经写过的角色和用途描述。`

const SOURCE_LOCAL_TEXT = `## 采集来源：本机

本次目标是运行 DSH 的本机（本机 = 当前主机）。获取刚性检测结果用 machine_context 工具 action="detect"（包含系统、硬件、网络地址、存储列表和用户自定义脚本采集的 custom 结果）；不要凭空猜测。
初始化时先调用 machine_context action="list" 查看已登记机器：如果当前主机名（本机）已经登记，不要新建，改按「以本机信息更新机器上下文」固定流程处理（先简要告诉用户找到旧记录，将对比更新，再继续）。
更新时按当前主机名找到已有机器记录；若未登记，请用户先执行初始化流程，不要在这里新建重复条目。`

const SOURCE_REMOTE_TEXT = `## 采集来源：远程（SSH）

本次目标是「本次远程连接信息」中指定的当前选中机器记录，不是运行 DSH 的本机。远程采集已由插件在会话开始前完成；刚性事实用 machine_context 工具 action="remote_facts" 加 probeId 读取，不要调用 action="detect"（那是本机事实），也不要自己通过 ssh 或其它命令重新采集或猜测。
远程 hostname 与当前记录已有 hostname 不一致时，必须先用 ask_user_question 询问用户是否用远程 hostname 覆盖（默认保留显示名 name，除非 name 为空）；不要自动新建重复记录，也不要修改其它机器。
如果当前记录尚未保存（新建中的空白记录），按初始化流程保存为新建记录；如果「本次远程连接信息」给出了目标记录 id，保存时使用该 id。`

const CREDENTIAL_LOCAL_TEXT = `## 凭据处理：本机

- authRef 只写凭据引用名，且必须是合法标识符（字母、数字、下划线，不能以数字开头，例如 SSH_LAPTOP），绝不写明文密码、私钥或 token。不要在对话里向用户索要或复述明文秘密：优先建议用户用 ~/.ssh/config 别名和 ssh-agent；确实需要密码/token 时由你起一个合法引用名写进 authRef，并明确告诉用户「保存后到左侧『机器上下文』面板找到这台机器的登录凭据行（或对应服务详情），点输入框右侧『设置』/『更新』输入值，它会存入 DSH 凭据服务（也可提前设同名环境变量）」，不要在聊天里让用户发密码。
- 如果用户明确说某台远程机器用本机私钥文件登录（如 ~/.ssh/id_ed25519），在 access 行写 authType="privateKey"、keyPath="~/.ssh/id_ed25519"（只记路径，不写私钥内容，也不写 authRef）；用 SSH 别名则写 authType="alias"、alias="<别名>"。`

const CREDENTIAL_REMOTE_TEXT = `## 凭据处理：远程（SSH）

- 本次登录凭据由面板在会话开始前输入，凭据值不会进入对话；不要向用户索要或复述明文密码、私钥或 token。
- 「本次远程连接信息」给出了本次的认证方式（authType）、私钥路径与是否可保存凭据；按对应分支处理，并在保存机器记录时把本次 SSH 连接作为一条 access 行保留/补充进机器记录（protocol 为 ssh，port、user 取自本次连接信息），保留其它已有 access 行：
  - authType 为 privateKey（本机私钥文件）：该方式只记录私钥路径，不保存凭据、也不询问是否保存。access 行写 authType="privateKey"、keyPath 填「本次远程连接信息」给出的私钥路径，alias 与 authRef 留空。
  - authType 为 password 且标明本次有可保存的临时凭据：在最终保存机器记录之前，用 ask_user_question 问一次是否保存本次登录凭据。header 写「保存本次登录凭据？」，question 里给出推荐引用名（默认值见本次远程连接信息；合法标识符只能是字母、数字、下划线且不能以数字开头，用户可改名或直接输入），并提供「不保存」选项。收到回答后：
    - 要保存：调用 machine_context 工具 action="save_remote_credential"，传 probeId 与 ref（用户确定的引用名），把凭据写入 DSH 凭据服务；access 行写 authType="password"、authRef=ref，alias 与 keyPath 留空。
    - 不保存：调用 machine_context 工具 action="discard_remote_credential"，传 probeId，临时凭据会被丢弃；access 行写 authType="password"、authRef 留空，alias 与 keyPath 留空。
  - authType 为 alias（SSH agent / 别名）：不询问保存凭据；access 行写 authType="alias"、alias 填本次别名，authRef 与 keyPath 留空。
- 如果本次凭据来源是「复用已有登录方式」（更新流程）：不要再询问保存，也不要改动既有 access 行的 authType / keyPath / alias / authRef，沿用原行，不要重复新增 access 行。
- 服务 authMode=own 的 authRef 规则同本机：只写合法引用名，需要时告诉用户在面板服务详情点凭据引用名输入框右侧的「设置」/「更新」。不要让用户在聊天里发明文密码。`

const INIT_WORKFLOW_TEXT = `## 初始化步骤

总原则：向用户提问要少：最多一次可跳过的开放式补充信息问题；收到回答或跳过后直接保存，不再等第二次确认。只在用户才能回答的事实和偏好上提问。

1. 按「采集来源」说明确定目标机器记录并获取刚性检测结果（本机用 action="detect"；远程用 action="remote_facts" 加 probeId）。
2. 机械可确定的字段直接采用：hostname、os、arch、cpu、memory、gpu、addresses、storage 的 mount/device/model/capacity/media（media 按策略修正）。以下字段也由你按事实和合理默认直接填，不要单独提问：
   - name：默认用 hostname；如果目标记录已有非空显示名 name，则保留该显示名。
   - role：机器类型。detect.role 有提示就直接采用（如 laptop/local）；没有提示时按机器形态推断最合适的预设（local 个人机 / laptop 笔记本 / workstation 工作站 / server 服务器 / nas / router）或自定义文本。
   - performance：按 CPU/内存推断默认档位（主流 CPU 且内存 ≥8GB 通常填「普通」或「主力」，低配填「弱机」）；拿不准填「普通」。
   - storage[].usage：按挂载点推断（/boot、/boot/efi = 引导分区；/ 或 /root = 系统根分区；/home = 用户数据；/mnt、/media、/data 等 = 数据盘/外部存储；其余拿不准可留空）。
   - purpose：机器的角色和用途，能合理推断就填（拿不准可留空，或放进第 4 步唯一一次提问）。
   - power、access、forbidden、maintenance 等选填字段：用户没提到就默认留空，不要逐项问「要不要登记」；services 是机器下的单层服务子实体，不在这里平铺，按第 6 步用 save_service 登记。
3. 按下方「预设策略」做二次加工（SMR 等）；注意事项、限制、服务、远程访问等用户提供的信息，由你自行归类到对应字段。
4. 如果需要收集用户补充信息（可选），用 ask_user_question 工具问一次，且只问一次：header 必须明确写成「可选补充（可跳过，跳过会直接保存）」，question 里说明本机/远程基本信息已检测完成，询问这台机器的角色和用途、需要记住的注意事项或使用限制、远程登录方式（如 SSH）或常驻服务等，并明确写「没有或不想填请直接点『跳过』，我会按检测结果直接保存」。不要用多选题问字段名/分类/是否登记，也不要逐字段提问。不要自己添加「跳过」选项——工具自带的跳过就是空回答（selected 为空且 custom 为空）；若用户点了自造的跳过选项或只表达跳过，一律按跳过处理。用户回答或跳过后由你自行归类（没有补充就直接用推断值）。
5. 按「凭据处理」段的规则完成凭据相关处理（本机按本机规则；远程按远程规则，必要时先询问是否保存本次登录凭据并取得 authRef）。
6. 收到回答或用户跳过后，立即把推断值、用户补充信息（如有）和凭据结果合成完整机器对象，调用 machine_context 工具 action="save" 并把机器对象放在 machineData 参数里；**不要再停下来等第二次确认**。新建时不传 id；如果「本次远程连接信息」指定了目标记录 id，要带上该 id 写入目标记录；不要把机密值写进任何字段；用户补充的信息由你自行归类，不要反问「写到哪个字段」。如果用户补充里提到这台机器上的服务，在机器保存成功后用 action="save_service" 加 machine 与 serviceData 逐个保存这些服务（可在同一步继续，不要停下来再问）。
7. 保存成功后向用户汇报已保存的关键内容（含每块盘的型号、media、SMR 结论与依据、已登记的服务）、未填写项，以及新开会话后首步注入才会更新；如果 access 或服务里有 authRef（服务为 authMode=own），提醒用户到面板该机器的登录凭据行或服务详情点凭据引用名输入框右侧的「设置」/「更新」（DSH 凭据服务），不要在聊天里发密码。如果工作区记忆里旧的流程说明或字段记录与本固定流程或本次保存结果冲突（例如仍要求保存前二次确认、仍写着已留空的字段），顺手更新或删除那条过时记忆，避免后续会话再被误导。`

const UPDATE_WORKFLOW_TEXT = `## 更新步骤

总原则：能由机械事实、旧记录或合理默认决定的由你直接处理；不要向用户逐字段提问或暴露内部字段名；合并后直接保存，最多只在需要用户决定时问一次。

1. 按「采集来源」说明确定已有机器记录，并读取旧记录：用 action="keys" 了解已有字段，再用 action="get" 读取与本次更新相关或可能需要保留的字段值（hostname、os、arch、cpu、memory、gpu、addresses、storage、role、purpose、performance、access、power、services、notes、forbidden、confirm_before、maintenance、custom 等）。
2. 按「采集来源」获取当前刚性检测结果（本机用 action="detect"；远程用 action="remote_facts" 加 probeId，不要用本机 detect）。
3. 对比旧记录与新检测事实，按以下规则合并（字段归类由你负责，不要问用户「写到哪个字段」，也不要问内部字段名）：
   - hostname / os / arch / cpu / memory / gpu：新事实非空则更新；检测不到则保留旧值。远程 hostname 与旧值不一致时按「采集来源」说明先询问用户是否覆盖。
   - role：机器类型。旧值非空时保留；但如果旧值明显是之前的机械默认（例如旧值为 local 而本次检测提示给出 laptop 等不同提示），直接采用本次提示并在变更摘要里说明，不单独提问。
   - performance：旧记录有值就保留；没有时按初始化规则从 CPU/内存推断默认值。
   - addresses：用新检测到的 lan 地址更新自动地址；保留用户手填的非 lan 条目；旧 lan 地址消失时在摘要中说明。
   - storage：按 mount（没有 mount 时按 device/model）匹配旧行：更新 device / model / capacity 与机械 media 提示；保留用户填写的 usage 与已确认的 SMR 结论；旧行 usage 为空时按挂载点推断（/boot 引导分区、/root 或 / 系统根分区等）；新型号按策略重新调研；新挂载点追加；消失的挂载点先问用户是否删除，未确认前不要删。
   - purpose、access、power、services、notes、forbidden、confirm_before、maintenance、custom、tags 默认保留旧值，只有用户明确同意才修改或追加；策略要求追加的条目（如新增 SMR 盘相关提醒）可以追加，并在摘要里说明。远程流程按「凭据处理」段补充/保留本次 SSH access 行。
   - services：默认保留旧服务；用户明确要求新增/修改/删除的服务用 action="save_service" / action="delete_service" 逐个处理（加 machine 与服务名/服务对象），不要重写整个 services 数组误删未提到的服务。服务字段同初始化：name、kind、protocol、port、endpoint、description、usage、notes、authMode（inherit 沿用机器登录凭据 / own 服务单独凭据）、authRef、custom。
4. 按下方「预设策略」只对新出现或型号变化的机械硬盘做 SMR 调研；型号未变且旧结论已有的直接沿用；明确 NVMe/SSD/CMR 的盘不要往 usage 里塞重复的「不涉及 SMR」说明。
5. 按「凭据处理」段的规则完成凭据相关处理（远程已有登录方式时跳过询问；本机按本机规则）。
6. 直接把合并结果调用 machine_context 工具，action="save" 保存（**不要再停下来等第二次确认**）；把要更新的字段放在 machineData 参数里（至少带 name；有 id 可带 id；改 storage 时传完整 storage 数组）。若遇到消失的挂载点且无法判断是否删除，可保留旧行而不是删除；只有确实需要用户决定时才用一次 ask_user_question，header 明确写「更新需要你决定」。
7. 保存成功后向用户汇报：哪些字段更新、哪些保留旧值、变更摘要（含服务的增改删，如有）；提醒新会话生效；如 access 或服务 authMode=own 的 authRef 尚未配置，提醒用户到面板点凭据引用名输入框右侧的「设置」/「更新」设置凭据。如果工作区记忆里旧的流程说明或字段记录与本固定流程或本次保存结果冲突，顺手更新或删除那条过时记忆。`

export const PROMPT_MODES = Object.freeze({
  'local-init': Object.freeze({ kind: 'init', source: 'local', title: '以本机信息初始化机器上下文' }),
  'local-update': Object.freeze({ kind: 'update', source: 'local', title: '以本机信息更新机器上下文' }),
  'remote-init': Object.freeze({ kind: 'init', source: 'remote', title: '以远程信息初始化机器上下文' }),
  'remote-update': Object.freeze({ kind: 'update', source: 'remote', title: '以远程信息更新机器上下文' }),
})

/** 固定流程片段注册表：每段只保存一份，供四种模式拼装。 */
export const PROMPT_SEGMENTS = Object.freeze({
  common: Object.freeze({ scope: 'all', text: COMMON_SEGMENT_TEXT }),
  sourceLocal: Object.freeze({ scope: 'source', text: SOURCE_LOCAL_TEXT }),
  sourceRemote: Object.freeze({ scope: 'source', text: SOURCE_REMOTE_TEXT }),
  credentialLocal: Object.freeze({ scope: 'source', text: CREDENTIAL_LOCAL_TEXT }),
  credentialRemote: Object.freeze({ scope: 'source', text: CREDENTIAL_REMOTE_TEXT }),
  initWorkflow: Object.freeze({ scope: 'action', text: INIT_WORKFLOW_TEXT }),
  updateWorkflow: Object.freeze({ scope: 'action', text: UPDATE_WORKFLOW_TEXT }),
})

const FLOW_SEGMENT_IDS = Object.freeze({
  'local-init': Object.freeze(['common', 'sourceLocal', 'credentialLocal', 'initWorkflow']),
  'local-update': Object.freeze(['common', 'sourceLocal', 'credentialLocal', 'updateWorkflow']),
  'remote-init': Object.freeze(['common', 'sourceRemote', 'remoteRuntime', 'credentialRemote', 'initWorkflow']),
  'remote-update': Object.freeze(['common', 'sourceRemote', 'remoteRuntime', 'credentialRemote', 'updateWorkflow']),
})

export const REMOTE_RUNTIME_PREVIEW_TEXT = `## 本次远程连接信息（运行时注入）

- probeId：<本次远程采集的 probeId>
- 目标机器记录：<当前选中的机器记录 / 新建中的记录>
- 登录形式：SSH
- 连接：<本次远程连接提供的地址、端口、用户名或 SSH 别名>
- 认证方式：<password（密码，凭据引用） / privateKey（本机私钥文件，只记路径） / alias（SSH 别名）>
- 私钥路径（写进 access.keyPath）：<本机私钥文件路径，如 ~/.ssh/id_ed25519；仅 privateKey 时出现>
- 本次凭据来源：<面板临时输入（可询问是否保存） / 复用已有登录方式（无需询问保存） / 本机私钥文件（无需保存，直接记录路径） / 本机 SSH agent 别名（无需保存）>
- 远程采集已完成；请用 machine_context action="remote_facts" 加 probeId 读取刚性事实，不要调用本机 action="detect"。`

/** 生成远程运行时的连接信息段（只包含非秘密信息）。 */
export function renderRemoteRuntimeSegment(runtime) {
  if (runtime === null || typeof runtime !== 'object') return REMOTE_RUNTIME_PREVIEW_TEXT
  const lines = ['## 本次远程连接信息（运行时注入）', '']
  lines.push(`- probeId：${runtime.probeId ?? ''}`)
  lines.push(`- 目标机器记录：${runtime.targetLabel ?? '当前选中的机器记录'}`)
  if (typeof runtime.targetId === 'string' && runtime.targetId.length > 0) {
    lines.push(`- 目标记录 id：${runtime.targetId}（保存时带到 machineData.id）`)
  } else {
    lines.push('- 目标记录 id：（无；保存时新建记录，不要传 id）')
  }
  lines.push(`- 登录形式：${runtime.methodLabel ?? 'SSH'}`)
  lines.push(`- 连接：${runtime.connectionLabel ?? ''}`)
  if (typeof runtime.authType === 'string' && runtime.authType.length > 0) {
    const authLabel = runtime.authType === 'privateKey'
      ? 'privateKey（本机私钥文件，只记路径）'
      : runtime.authType === 'alias'
        ? 'alias（SSH 别名，走 ssh-agent）'
        : 'password（密码，凭据引用）'
    lines.push(`- 认证方式（写进 access.authType）：${authLabel}`)
  }
  if (typeof runtime.keyPath === 'string' && runtime.keyPath.length > 0) {
    lines.push(`- 私钥路径（写进 access.keyPath）：${runtime.keyPath}`)
  }
  const saveLabel = runtime.canSaveCredential === true
    ? '面板临时输入，可在保存前询问是否保存到 DSH 凭据服务'
    : runtime.credentialReused === true
      ? '复用已有登录方式，无需再询问保存凭据'
      : runtime.credentialSource === 'keyFile'
        ? '本机私钥文件，无需保存凭据，直接记录私钥路径'
        : '使用本机 SSH agent / 别名，无临时凭据需要保存'
  lines.push(`- 本次凭据来源：${saveLabel}`)
  if (runtime.canSaveCredential === true) {
    lines.push(`- 推荐凭据引用名：${runtime.defaultRefName ?? 'SSH_<HOST>'}`)
  }
  lines.push('')
  lines.push('远程采集已完成；请用 machine_context action="remote_facts" 加 probeId 读取刚性事实，不要调用本机 action="detect"。')
  return lines.join('\n')
}

function modeKey(kind, source) {
  const k = kind === 'update' ? 'update' : 'init'
  const src = source === 'remote' ? 'remote' : 'local'
  return `${src}-${k}`
}

export function flowHeading(modeSpec) {
  return `# 固定流程：${modeSpec.title}\n\n你必须严格按以下步骤执行；这是插件固定流程，不能跳过或改写成其他流程。`
}

export function flowSegmentIds(kind, source) {
  return FLOW_SEGMENT_IDS[modeKey(kind, source)] ?? FLOW_SEGMENT_IDS['local-init']
}

function baseSegmentText(id) {
  if (id === 'remoteRuntime') return REMOTE_RUNTIME_PREVIEW_TEXT
  return PROMPT_SEGMENTS[id]?.text ?? ''
}

/** 中文基础版拼装（无翻译）；runtime 可覆盖远程运行时段。 */
export function composeFlowBase(kind, source, runtime) {
  const key = modeKey(kind, source)
  const spec = PROMPT_MODES[key]
  const ids = flowSegmentIds(kind, source)
  const segments = ids.map(id => ({
    id,
    scope: id === 'remoteRuntime' ? 'runtime' : (PROMPT_SEGMENTS[id]?.scope ?? 'mode'),
    text: id === 'remoteRuntime' ? renderRemoteRuntimeSegment(runtime) : baseSegmentText(id),
  }))
  return {
    mode: key,
    kind: spec.kind,
    source: spec.source,
    title: spec.title,
    heading: flowHeading(spec),
    segments,
    text: [flowHeading(spec), ...segments.map(seg => seg.text)].join('\n\n'),
  }
}

export const FIXED_INIT_FLOW = composeFlowBase('init', 'local').text
export const FIXED_UPDATE_FLOW = composeFlowBase('update', 'local').text
export const FIXED_REMOTE_INIT_FLOW = composeFlowBase('init', 'remote').text
export const FIXED_REMOTE_UPDATE_FLOW = composeFlowBase('update', 'remote').text

function normalizeLocale(locale) {
  return typeof locale === 'string' && locale.trim().length > 0 ? locale.trim() : 'zh'
}

function isChineseLocale(locale) {
  return normalizeLocale(locale).toLowerCase().startsWith('zh')
}

export function loadPromptOverrides(dataDir) {
  const file = promptsFileIn(dataDir)
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const overrides = parsed?.overrides
    if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) return {}
    const clean = {}
    for (const [locale, value] of Object.entries(overrides)) {
      if (typeof value === 'string' && value.trim().length > 0) clean[normalizeLocale(locale).toLowerCase()] = value
    }
    return clean
  } catch {
    return {}
  }
}

function writePromptOverrides(dataDir, overrides) {
  mkdirSync(dataDir, { recursive: true })
  const file = promptsFileIn(dataDir)
  const temp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`
  writeFileSync(temp, `${JSON.stringify({ version: PROMPTS_VERSION, overrides }, null, 2)}\n`, 'utf8')
  renameSync(temp, file)
}

export function savePromptOverride(dataDir, locale, text) {
  const key = normalizeLocale(locale).toLowerCase()
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new StoreError('invalid-input', '策略区内容不能为空')
  }
  const overrides = loadPromptOverrides(dataDir)
  overrides[key] = text
  writePromptOverrides(dataDir, overrides)
  return { locale: key, text }
}

/** 用导入的策略覆盖版整体替换（用于导出/导入迁移）。 */
export function replacePromptOverrides(dataDir, overrides) {
  const clean = {}
  if (overrides !== null && typeof overrides === 'object' && !Array.isArray(overrides)) {
    for (const [locale, value] of Object.entries(overrides)) {
      if (typeof value === 'string' && value.trim().length > 0) clean[normalizeLocale(locale).toLowerCase()] = value
    }
  }
  writePromptOverrides(dataDir, clean)
  return clean
}

export function resetPromptOverride(dataDir, locale) {
  const key = normalizeLocale(locale).toLowerCase()
  const overrides = loadPromptOverrides(dataDir)
  if (Object.prototype.hasOwnProperty.call(overrides, key)) {
    delete overrides[key]
    writePromptOverrides(dataDir, overrides)
  }
  return { locale: key }
}

/** 读取某语言下当前生效的策略区文本；非中文且无用户覆盖版时按需翻译基础版。 */
export async function getEffectivePolicy(ctx, dataDir, locale) {
  const requested = normalizeLocale(locale)
  const key = requested.toLowerCase()
  const overrides = loadPromptOverrides(dataDir)
  if (typeof overrides[key] === 'string') {
    return { locale: requested, text: overrides[key], source: 'override' }
  }
  if (isChineseLocale(requested)) {
    return { locale: requested, text: DEFAULT_POLICY_TEXT, source: 'base' }
  }
  const translated = await translateMarkdown(ctx, dataDir, DEFAULT_POLICY_TEXT, requested)
  return { locale: requested, text: translated, source: 'translated' }
}

/** 取多段拼装后的固定流程片段（非中文按段翻译并缓存），供会话注入与设置页预览。 */
export async function getFlowComposition(ctx, dataDir, options = {}) {
  const { kind = 'init', source = 'local', locale = 'zh', runtime } = options
  const requested = normalizeLocale(locale)
  const base = composeFlowBase(kind, source, runtime)
  if (isChineseLocale(requested)) return base
  const [heading, ...texts] = await Promise.all([
    translateMarkdown(ctx, dataDir, base.heading, requested),
    ...base.segments.map(segment => translateMarkdown(ctx, dataDir, segment.text, requested)),
  ])
  const segments = base.segments.map((segment, index) => ({
    id: segment.id,
    scope: segment.scope,
    text: texts[index],
  }))
  return {
    ...base,
    heading,
    segments,
    text: [heading, ...segments.map(segment => segment.text)].join('\n\n'),
  }
}

/** 取固定流程文本（非中文按段翻译并缓存）。 */
export async function getFixedFlow(ctx, dataDir, kind, locale, source = 'local') {
  const composition = await getFlowComposition(ctx, dataDir, { kind, source, locale })
  return composition.text
}

/** 拼出注入目标会话的完整说明（固定流程 + 策略区）。 */
export async function buildSessionInstructions(ctx, dataDir, kind, locale, options = {}) {
  const requested = normalizeLocale(locale)
  const source = options.source === 'remote' ? 'remote' : 'local'
  const [composition, policy] = await Promise.all([
    getFlowComposition(ctx, dataDir, { kind, source, locale: requested, runtime: options.runtime }),
    getEffectivePolicy(ctx, dataDir, requested),
  ])
  return [
    '<system-reminder>',
    composition.text.trim(),
    '',
    policy.text.trim(),
    '</system-reminder>',
  ].join('\n')
}

/** 新会话里那条用户可见的开场消息。 */
export async function buildSessionGreeting(ctx, dataDir, kind, locale, source = 'local') {
  const remote = source === 'remote'
  const base = remote
    ? (kind === 'update'
      ? '请用远程采集到的信息更新当前选中的机器记录。'
      : '请用远程采集到的信息初始化当前选中的机器记录。')
    : (kind === 'update'
      ? '请更新当前这台机器的机器上下文。'
      : '请初始化当前这台机器的机器上下文。')
  const requested = normalizeLocale(locale)
  if (isChineseLocale(requested)) return base
  if (requested.toLowerCase().startsWith('en')) {
    if (remote) {
      return kind === 'update'
        ? 'Update the selected machine record from the remotely collected facts.'
        : 'Initialize the selected machine record from the remotely collected facts.'
    }
    return kind === 'update'
      ? 'Update the machine context for this machine.'
      : 'Initialize the machine context for this machine.'
  }
  try {
    return await translateMarkdown(ctx, dataDir, base, requested)
  } catch {
    if (remote) {
      return kind === 'update'
        ? 'Update the selected machine record from the remotely collected facts.'
        : 'Initialize the selected machine record from the remotely collected facts.'
    }
    return kind === 'update'
      ? 'Update the machine context for this machine.'
      : 'Initialize the machine context for this machine.'
  }
}

/** 校验用户提交的策略区是否包含关键流程词（只做提示，不阻止保存）。 */
export function policyLooksUsual(text) {
  return typeof text === 'string' && text.trim().length > 0
}
