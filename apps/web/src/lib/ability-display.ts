import type { Ability } from "../../../../packages/workbench/src/contracts";

// A name-only row keeps an ability's own reviewed description.
type DisplayCopy = readonly [name: string, description?: string];
export type AbilityDisplay = {
  name: string;
  description: string;
  originalName: string;
  type: "技能" | "应用连接" | "工具";
  origin: "系统内置" | "自行添加" | "WorkBuddy";
};

// Display copy reviewed against the local OpenClaw skill manifests.
// Keep machine-specific provenance and original descriptions out of this catalog.
const skills: Readonly<Record<string, DisplayCopy>> = {
  "1password": ["1Password 密码管理", "通过 1Password 命令行读取或注入所需凭据"],
  "apple-notes": ["苹果备忘录", "创建、查找、编辑和导出苹果备忘录"],
  "apple-reminders": ["苹果提醒事项", "管理提醒事项、清单和完成状态"],
  "bear-notes": ["Bear 笔记", "创建、搜索和管理 Bear 笔记"],
  blogwatcher: ["博客订阅", "跟踪博客和 RSS 订阅的更新"],
  blucli: ["BluOS 音响控制", "发现 BluOS 设备并控制播放、分组和音量"],
  bluebubbles: ["BlueBubbles 消息", "通过 BlueBubbles 收发和管理 iMessage 消息"],
  camsnap: ["摄像头画面", "从网络摄像头或本机摄像头截取画面和片段"],
  canvas: ["画布展示", "在连接的画布面板中展示内容并控制显示"],
  clawhub: ["ClawHub 扩展管理", "搜索、安装和更新 ClawHub 插件与技能"],
  "coding-agent": ["编程代理协作", "将编程任务交给 Codex 等编程代理执行"],
  "control-ui": ["OpenClaw 控制台", "操作控制台、整理会话并排查连接问题"],
  "create-template": ["创建代理模板", "将当前代理整理成可分享和审阅的模板"],
  "diagram-maker": ["绘制图解", "为概念、架构和流程制作图解"],
  discord: ["Discord 社群消息", "通过消息工具管理 Discord 消息和频道"],
  eightctl: ["Eight Sleep 睡眠设备", "查看和控制 Eight Sleep 温度、闹钟与计划"],
  gemini: ["Gemini 命令行", "通过 Gemini 命令行提问、总结和生成内容"],
  "gh-issues": ["GitHub 问题协作", "读取 GitHub 问题并协作修复和处理审查意见"],
  gifgrep: ["动图搜索", "搜索和下载动图并提取静态画面"],
  github: ["GitHub 仓库协作", "管理 GitHub 问题、合并请求和持续集成结果"],
  gog: ["Google 办公套件", "处理 Google 邮件、日历、云盘和办公文档"],
  goplaces: ["Google 地点搜索", "搜索地点并查看地址、详情和评价"],
  healthcheck: ["主机安全检查", "检查主机访问、更新、备份和安全配置"],
  himalaya: ["Himalaya 邮件管理", "通过 IMAP 和 SMTP 阅读、搜索和发送邮件"],
  imsg: ["苹果信息", "查看 iMessage 和短信记录并发送消息"],
  mcporter: ["MCP 服务管理", "配置、连接和调用 MCP 服务与工具"],
  "meme-maker": ["制作表情梗图", "搜索梗图模板并制作图片"],
  "model-usage": ["模型用量统计", "汇总本机记录中的模型用量和费用"],
  "nano-pdf": ["PDF 编辑", "用自然语言指令修改 PDF 文档"],
  "node-connect": ["设备连接排查", "排查浏览器和移动设备的授权、配对与连接问题"],
  "node-inspect-debugger": ["Node.js 调试", "使用断点和性能分析工具调试 Node.js 程序"],
  notion: ["Notion 文档管理", "搜索和管理 Notion 页面、文件与数据源"],
  obsidian: ["Obsidian 知识库", "查找和编辑 Obsidian 笔记、任务与链接"],
  "openai-whisper": ["Whisper 本机转写", "在本机将语音转成文字"],
  "openai-whisper-api": ["OpenAI 语音转写", "通过 OpenAI 语音接口将音频转成文字"],
  openhue: ["飞利浦 Hue 灯光", "控制 Hue 灯光和场景"],
  oracle: ["Oracle 模型复核", "将选定文件交给另一模型审阅、调试或分析"],
  ordercli: ["Foodora 订单查询", "查看 Foodora 历史订单和当前订单状态"],
  peekaboo: ["Peekaboo 桌面操作", "截取 macOS 界面并执行桌面交互"],
  "python-debugpy": ["Python 调试", "通过断点、交互调试或远程附加排查 Python 程序"],
  sag: ["ElevenLabs 语音朗读", "通过 ElevenLabs 将文字转换为语音"],
  "session-logs": ["会话日志检索", "搜索和分析历史会话日志"],
  "sherpa-onnx-tts": ["离线语音朗读", "在本机离线将文字转换为语音"],
  "skill-creator": ["技能编写", "创建、审阅和修整技能说明及配套资源"],
  slack: ["Slack 工作消息", "管理 Slack 消息、回应和置顶内容"],
  songsee: ["音频特征可视化", "从音频生成频谱图和特征图"],
  sonoscli: ["Sonos 音响控制", "发现 Sonos 音响并控制播放、音量和分组"],
  spike: ["可行性原型验证", "用短期原型验证方案并比较可行性"],
  "spotify-player": ["Spotify 音乐播放", "搜索 Spotify 音乐并控制播放"],
  summarize: ["内容摘要与转写", "总结网页、视频、播客和本机文件的内容"],
  taskflow: ["多步任务协调", "协调多步任务的执行状态、等待和子任务"],
  "taskflow-inbox-triage": ["收件箱分流示例", "演示收件分流、等待回复和后续汇总流程"],
  "things-mac": ["Things 待办管理", "管理 Things 3 待办事项、项目和标签"],
  tmux: ["终端会话控制", "控制 tmux 终端会话并读取程序输出"],
  trello: ["Trello 看板管理", "管理 Trello 看板、列表和卡片"],
  "video-frames": ["视频画面提取", "从视频提取静态画面或短片段"],
  visualize: ["交互可视化", "为内容创建可视化展示或仪表盘组件"],
  "voice-call": ["语音通话", "通过语音通话插件发起通话"],
  wacli: ["WhatsApp 消息管理", "发送 WhatsApp 消息并同步和搜索历史记录"],
  weather: ["天气查询", "查询当前天气和天气预报"],
  xurl: ["X 平台操作", "发布和搜索 X 帖子并管理回复与私信"],
  "add-model-provider": ["添加模型连接", "配置模型提供方并验证连接是否可用"],
  "cloud-image-bake": ["云工作环境镜像", "制作、选择和验证云工作环境镜像"],
  "configure-channel": ["消息渠道配置", "配置消息渠道并验证连接"],
  "diagnose-gateway": ["网关故障排查", "只读检查网关、配置和渠道连接故障"],
  "acp-router": ["编程代理路由", "将编程协作请求交给相应的代理会话"],
  // Our own methods already carry reviewed Chinese descriptions in their manifests,
  // so only the name needs copy here.
  "livingbot-diagrams": ["交互图解"],
  "zh-humanizer": ["中文去 AI 味"],
  "browser-automation": ["浏览器自动化", "操作网页并处理多步交互和页面状态恢复"],
};

const tools: Readonly<Record<string, DisplayCopy>> = {
  read: ["读取文件", "读取文件内容"],
  write: ["创建文件", "将内容写入指定文件"],
  edit: ["修改文件", "替换文件中的指定内容"],
  apply_patch: ["精确修改文件", "通过补丁修改文件内容"],
  ls: ["浏览文件夹", "列出文件夹中的文件"],
  exec: ["运行本机命令", "执行本机命令并读取结果"],
  process: ["管理运行程序", "查看运行中的程序并与其交互"],
  memory_search: ["检索记忆", "搜索已保存的记忆和相关记录"],
  memory_get: ["读取记忆来源", "读取记忆来源中的指定内容"],
  ask_user: ["向你提问", "请求完成任务所需的信息"],
  web_search: ["搜索网页", "搜索网络上的相关资料"],
  web_fetch: ["阅读网页", "获取指定网页的内容"],
  browser: ["操作浏览器", "浏览网页并执行页面交互"],
  cron: ["定时任务", "安排和管理定时工作"],
  image: ["查看图片", "读取和分析图片内容"],
  imagegen: ["生成图片", "根据要求生成或编辑图片"],
  sessions_create: ["创建会话", "创建用于处理任务的新会话"],
  sessions_history: ["查阅会话记录", "读取指定会话的历史消息"],
  sessions_list: ["查看会话", "列出可访问的会话"],
  sessions_spawn: ["分派协作任务", "创建代理协作任务"],
  sessions_send: ["发送会话消息", "向指定会话发送消息"],
  sessions_yield: ["等待协作结果", "等待协作任务返回结果"],
  sessions_search: ["搜索会话", "在可访问的会话记录中搜索内容"],
  session_status: ["查看会话状态", "查看当前会话的运行状态"],
  message: ["发送消息", "通过已连接的消息渠道发送和管理消息"],
  canvas: ["控制画布", "在连接的画布中展示内容"],
  nodes: ["管理连接设备", "查看和操作已连接的设备"],
  gateway: ["管理网关", "查看和调整网关运行配置"],
  agents_list: ["查看可用代理", "列出可参与协作的代理"],
  subagents: ["管理协作代理", "查看和管理已分派的代理任务"],
  tts: ["文字转语音", "将文字转换为语音"],
  pdf: ["阅读 PDF", "读取和分析 PDF 文档"],
  video: ["分析视频", "读取和分析视频内容"],
  livingbot_conversations: ["回顾对话", "查找和读取已有对话"],
  livingbot_deliver_file: ["交付文件", "将完成的文件交付到对话中"],
  livingbot_report_privately: ["私聊汇报", "通过私聊汇报任务进展或结果"],
  livingbot_assign_group: ["分派群内工作", "将群内工作分派给相应伙伴"],
  livingbot_message_bot: ["给伙伴 Bot 发消息", "向主人 @ 的伙伴 Bot 提问或转办工作"],
  call_user: ["语音来电", "向你发起语音通话"],
  end_call: ["结束通话", "结束当前语音通话"],
  presence: ["在线状态", "查看谁在线、连接了哪些设备、最近有哪些活动"],
  sessions: ["会话设置", "查看和调整会话所属者、云配置等会话级设置"],
  conversations_list: ["外部对话列表", "列出可以发送消息的外部对话地址"],
  conversations_send: ["向外部对话发送", "向指定的外部对话发送消息"],
  conversations_turn: ["外部对话轮次", "向外部对话发送并等待对方回复"],
  get_goal: ["查看目标", "读取本次会话当前的目标"],
  create_goal: ["创建目标", "为本次会话新建一个目标"],
  update_goal: ["更新目标", "把目标标记为完成或受阻"],
  skills_search: ["搜索技能", "在已安装且可用的技能中搜索"],
  skills_read: ["读取技能说明", "读取某个已安装技能的完整说明"],
  skill_workshop: ["技能工作台", "保存、改进、归档和恢复学到的技能"],
  image_generate: ["生成图片", "按描述生成或编辑图片"],
  view_image: ["查看图片", "读取并理解图片内容"],
  music_generate: ["生成音乐", "按描述生成音乐"],
  video_generate: ["生成视频", "按描述生成视频"],
  computer: ["操作电脑桌面", "控制本机或已配对设备的桌面界面"],
  terminal: ["终端管理", "管理从对话里打开的终端会话"],
  screen: ["操作界面", "驱动操作端的网页界面"],
  portal: ["分配访问入口", "为本地应用或开发服务分配可访问的入口"],
  theme: ["外观设置", "查看和调整当前用户的外观主题"],
  dashboard: ["会话看板", "查看和安排本次会话的看板组件"],
  automations: ["定时与提醒", "安排提醒、定时自动化和唤醒事件"],
  transcripts: ["会议转写", "开始、导入、总结或查看会议记录"],
  plugins: ["插件管理", "查看、搜索、安装和启停插件"],
  openclaw: ["内核维护", "把系统级安装与修复交给单独的一轮处理"],
  mobile_ui: ["操作手机界面", "通过无障碍信息控制已配对的安卓应用"],
  node_inference: ["本机模型推理", "发现并运行配对设备上已安装的本地模型"],
  talk_voice: ["通话语音", "查看或更换当前实时通话的语音"],
  intent: ["常驻意图", "创建、查看或取消按事件触发的常驻意图"],
  progress_card: ["会话进度卡", "维护会话旁显示的唯一进度状态"],
  decision_evaluate: ["证据评估", "用决策模型评估已列出的证据"],
  agents_wait: ["等待协作代理", "等待已分派的协作代理返回结果"],
  suggest_task: ["建议后续任务", "提交一条待你确认的后续工作建议"],
  dismiss_task: ["撤回任务建议", "撤回一条尚未处理的任务建议"],
  dir_list: ["查看设备目录", "列出已配对设备上的目录内容"],
  dir_fetch: ["取回整个目录", "从已配对设备取回完整目录（含隐藏文件）"],
  file_fetch: ["读取设备文件", "从已配对设备按路径取回文件"],
  file_write: ["写入设备文件", "在已配对设备上按路径写入文件"],
  github_read: ["读取 GitHub 条目", "读取公开的 issue、合并请求、提交或工作流记录"],
  github_search: ["搜索 GitHub", "在指定仓库中搜索公开的 issue 或合并请求"],
  github_publish: ["发布 GitHub 草稿", "把本次会话的修改发布为 GitHub 草稿合并请求"],
  github_identity_status: ["GitHub 身份状态", "检查当前 GitHub 身份与凭据是否可用"],
  code_execution: ["沙箱代码分析", "在远端沙箱中运行分析脚本"],
  secrets: ["凭据读取", "查看可用凭据，并在需要时向你请求新的凭据"],
  x_search: ["搜索 X 帖子", "在 X 上搜索帖子"],
  show_figure: ["插入图示", "在回复旁直接展示图解、图表或可交互页面"],
  show_widget: ["插入组件", "在对话或看板中展示可交互组件"],
  widget_guidelines: ["可视化规范", "取回绘制图示前的样式与布局规范"],
  livingbot_admin: ["伙伴管理", "查看和管理伙伴的指令、记忆与设置"],
  livingbot_configure_credentials: ["配置账号凭据", "在对话框里完成能力所需的账号登录与凭据"],
  livingbot_health_check: ["伙伴体检", "检查上下文、记忆与技能，改好文件并留备份"],
  livingbot_revise_document: ["精确修订文档", "按唯一文本锚点精确修改文档并交付新版本"],
  livingbot_scratchpad: ["待办", "记录和管理之后要办的事"],
  livingbot_prompts: ["提示词库", "查看和管理收藏的常用提示词"],
  livingbot_sign_in_connection: ["账号登录入口", "为连接能力发起账号登录"],
};

// 从 WorkBuddy 移植到本地办公资源包（local/office-runtime）的技能。
// 显式名单：只用于列表展示的名称与来源标识，不影响能力本身是否可用。
const workbuddySkills: Readonly<Record<string, DisplayCopy>> = {
  "local-office-tables": ["本地表格", "读取、分析、清洗或生成本地电子表格"],
  "local-office-documents": ["本地 Word 文档", "创建、排版和精确修改本地 DOCX"],
  "local-office-html": ["本地 HTML", "生成文档 HTML、离线报告与交互看板"],
  "local-office-pdf": ["本地 PDF 阅读", "读取和理解本地 PDF 的文字、表格与图片页"],
  "local-office-pptx": ["本地 PowerPoint 阅读", "读懂本地 PPT 的分页文字、结构与备注"],
};

const addedBrands: Readonly<Record<string, DisplayCopy>> = {
  "livingbot-ima": ["腾讯 IMA 知识库", "搜索和使用腾讯 IMA 知识库内容"],
  "tencent-ima": ["腾讯 IMA 知识库", "搜索和使用腾讯 IMA 知识库内容"],
  ima: ["腾讯 IMA 知识库", "搜索和使用腾讯 IMA 知识库内容"],
  腾讯ima: ["腾讯 IMA 知识库", "搜索和使用腾讯 IMA 知识库内容"],
  "livingbot-feishu": ["飞书 CLI", "通过飞书命令行处理消息、文档和协作事务"],
  "feishu-cli": ["飞书 CLI", "通过飞书命令行处理消息、文档和协作事务"],
  飞书cli: ["飞书 CLI", "通过飞书命令行处理消息、文档和协作事务"],
  "livingbot-ego-browser": ["Ego 浏览器", "通过 Ego 浏览器操作网页"],
  "ego-browser": ["Ego 浏览器", "通过 Ego 浏览器操作网页"],
  "livingbot-qq-email": ["QQ 邮箱", "通过 QQ 邮箱收发和查找邮件"],
  "qq-email": ["QQ 邮箱", "通过 QQ 邮箱收发和查找邮件"],
  "qq-mail": ["QQ 邮箱", "通过 QQ 邮箱收发和查找邮件"],
  qq邮箱: ["QQ 邮箱", "通过 QQ 邮箱收发和查找邮件"],
  local_office: ["本机 Office 文件", "在本机读写 Word、Excel、PowerPoint 和思维导图文件"],
};

const builtinSources = new Set([
  "builtin",
  "built-in",
  "core",
  "livingbot",
  "openclaw-bundled",
  "openclaw-custodian",
]);
const addedSources = new Set([
  "private",
  "migrated",
  "workspace",
  "managed",
  "marketplace",
  "mcp",
  "openclaw-workspace",
  "openclaw-managed",
  "agents-skills-personal",
  "agents-skills-project",
]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

// Character detection only; this does not judge the meaning of prose.
function hasChinese(value: string): boolean {
  return /\p{Script=Han}/u.test(value);
}

// One line is all a row can show, so a long description stops at its first
// sentence. An empty answer stays empty: a row with nothing to say should not
// promise detail the sheet cannot add.
function snippet(value: string): string {
  if (value === "" || value.toLowerCase() === "tool") return "";
  const sentence = value.split(/(?<=[。！？.!?])\s/)[0] ?? value;
  return sentence.length <= 120 ? sentence : `${sentence.slice(0, 119).trimEnd()}…`;
}

/** List presentation only. The Ability and its original detail copy stay untouched. */
export function abilityDisplay(ability: Ability): AbilityDisplay {
  const native = record(ability.configuration?.native);
  const originalName = text(native.nativeName) || text(ability.name);
  // Connection names carry spacing that a catalog key never does (“QQ 邮箱”),
  // so the lookup ignores it rather than keeping a second spelling of each key.
  const key = originalName.toLowerCase().replace(/\s+/g, "");
  const type: AbilityDisplay["type"] =
    native.nativeKind === "tool"
      ? "工具"
      : ability.kind === "service" ||
          ability.kind === "connector" ||
          native.nativeKind === "service"
        ? "应用连接"
        : native.nativeKind === "skill" || ability.kind === "method"
          ? "技能"
          : "工具";
  const sources = [text(native.nativeSource), text(native.source), ability.source];
  const source = sources.find(Boolean) ?? "";
  const brand = Object.hasOwn(addedBrands, key) ? addedBrands[key] : undefined;
  const builtin =
    !brand &&
    !sources.some((source) => addedSources.has(source)) &&
    (native.bundled === true || builtinSources.has(source));
  const origin: AbilityDisplay["origin"] = Object.hasOwn(workbuddySkills, key)
    ? "WorkBuddy"
    : builtin
      ? "系统内置"
      : "自行添加";
  const catalog = type === "技能" ? skills : type === "工具" ? tools : undefined;
  const known =
    (catalog && Object.hasOwn(catalog, key) ? catalog[key] : undefined) ??
    (Object.hasOwn(workbuddySkills, key) ? workbuddySkills[key] : undefined);
  const chineseName = hasChinese(ability.name)
    ? text(ability.name)
    : hasChinese(originalName)
      ? originalName
      : undefined;
  // A Bot's own wording wins for what the Bot added; our reviewed copy wins for
  // what ships with the product. Either way the upstream name is the last resort
  // and is shown as it is, never wrapped in a category prefix.
  const upstreamName = originalName || type;
  const upstreamDescription = snippet(text(ability.description));
  return {
    name:
      brand?.[0] ??
      (builtin
        ? (known?.[0] ?? chineseName ?? upstreamName)
        : (chineseName ?? known?.[0] ?? upstreamName)),
    description:
      brand?.[1] ??
      (builtin
        ? (known?.[1] ?? upstreamDescription)
        : (hasChinese(text(ability.description)) ? upstreamDescription : "") ||
          known?.[1] ||
          upstreamDescription),
    originalName,
    type,
    origin,
  };
}
