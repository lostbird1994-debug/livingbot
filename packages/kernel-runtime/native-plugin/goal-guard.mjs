/**
 * Goal-mode guard + goal tools.
 *
 * `before_tool_call`: in a goal project group (a normal group conversation owned by a goal),
 * every tool call is classified locally with `classifyGoalCall` and sent to the host's
 * `/api/kernel/goal-policy`. The host decides: allow (read-only / goal tools), allow_proxy or
 * allow_ticket (covered by the approved plan or a user ticket; recorded through
 * `/api/kernel/goal-action`), require_user (outside the plan or irreversible; the host writes
 * an action card and cancels the run), or block (hard refusal, cancels the run). There is no
 * approval dialog here: everything that needs the user goes through a card in the project
 * group, and the run stops.
 *
 * Fail closed: if the policy or action endpoint cannot be reached, the call is blocked.
 *
 * `goal_*` tools: the exact list from `GOAL_TOOL_NAMES`, forwarded to `/api/kernel/goal-tool`.
 * They are only visible in group-conversation sessions; the host authorizes role, task and
 * state for each call.
 */
import { classifyGoalCall, GOAL_TOOL_NAMES, isGoalToolName } from "./goal-guard-classify.mjs";

const POLICY_TIMEOUT_MS = 5_000;
const ACTION_TIMEOUT_MS = 8_000;
const TOOL_TIMEOUT_MS = 30_000;

const GROUP_SESSION = /^agent:[^:\s]+:livingbot:group:[^:\s]+$/;
const PRIVATE_SESSION = /^agent:([^:\s]+):explicit:livingbot-[^:\s]+$/;
const SUPER_ADMIN_AGENT_ID = "system-super-admin";

/** 目标首页：CEO 自己的私聊主会话，可以给「实施方案」（草案卡），不建项目群。 */
function isCeoHomeContext(context) {
  if (!context || context.agentId !== SUPER_ADMIN_AGENT_ID) return false;
  const match = typeof context.sessionKey === "string" ? PRIVATE_SESSION.exec(context.sessionKey) : null;
  return Boolean(match && match[1] === SUPER_ADMIN_AGENT_ID);
}

const BLOCK_MESSAGES = {
  supervisor_write: "CEO（项目负责人）在目标会话里只能只读，不能修改文件、执行写操作或调用会影响系统的工具。",
  goal_paused: "目标已暂停，当前不能继续执行工具调用。",
  goal_not_active: "目标当前不在进行中，不能继续执行工具调用。",
  brief_unconfirmed: "实施方案还没有经过用户确认，暂时不能执行写操作。",
  no_authorization: "任务还没有获得用户对方案与预算的批准，暂时不能执行这个动作。",
  task_finished: "任务已经结束，不能再执行工具调用。",
  budget_exhausted: "任务预算已用完，任务已挂起等待用户处理。",
  expired: "动作授权已过期，不能再执行这个动作。",
};

const USER_MESSAGES = {
  not_in_plan: "这个动作不在已批准的方案里，已在项目群发出确认卡等待用户确认；确认前请停止，不要重试。",
  irreversible: "这个动作不可逆，已在项目群发出确认卡等待用户确认；确认前请停止，不要重试。",
  system_action: "这个动作会影响系统设置，已在项目群发出确认卡等待用户确认；确认前请停止，不要重试。",
  network: "目标模式下的联网动作需要用户确认，已在项目群发出确认卡等待用户确认；确认前请停止，不要重试。",
  hard_rule_kind: "这个动作类型触发了硬规则，已在项目群发出确认卡等待用户确认；确认前请停止，不要重试。",
  hard_rule_path: "这个路径触发了硬规则，已在项目群发出确认卡等待用户确认；确认前请停止，不要重试。",
  unresolved_path: "无法确认这次调用涉及的路径，已在项目群发出确认卡等待用户确认；确认前请停止，不要重试。",
  unclassified: "无法判断这个工具调用的风险，已在项目群发出确认卡等待用户确认；确认前请停止，不要重试。",
};

const POLICY_UNAVAILABLE = "目标守卫暂时无法向工作台确认权限，已阻止本次工具调用。请不要重试，直接告知用户稍后再试。";
const ACTION_UNAVAILABLE = "目标守卫暂时无法向工作台记录本次动作，已阻止本次工具调用。请稍后重试或告知用户。";
const TICKET_GONE = "这次动作的授权票据已失效或已被使用，已在项目群重新发出确认卡等待用户确认；确认前请停止，不要重试。";

function isGroupSession(sessionKey) {
  return typeof sessionKey === "string" && GROUP_SESSION.test(sessionKey);
}

function plainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function blockReasonFor(decision) {
  const route = typeof decision?.route === "string" ? decision.route : "";
  const reason = typeof decision?.reason === "string" ? decision.reason : "";
  if (route === "block") return BLOCK_MESSAGES[reason] ?? "目标守卫阻止了这次工具调用。";
  return USER_MESSAGES[reason] ?? "这个动作需要用户确认，已在项目群发出确认卡等待用户确认；确认前请停止，不要重试。";
}

/* ------------------------------- tool schemas ------------------------------- */

const RISK_ENUM = ["read", "reversible", "irreversible", "system"];
const ACTION_KIND_ENUM = ["delete", "move", "update", "install", "uninstall", "system", "network", "other"];
const PREFERENCE_SCOPE_ENUM = ["delete", "move", "update", "budget", "plan", "general"];

const GOAL_TOOLS = [
  {
    name: "goal_open",
    label: "开启目标",
    description:
      "CEO 专用：用户在自己的主会话里说出了一个目标时调用，只传用户原话 intent（可加简短 title）。调用后会创建项目群并把你拉进去负责对齐。用户只是闲聊或还没说要开启目标时不要调用。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["intent"],
      properties: {
        intent: { type: "string", description: "用户说出的一句话目标原文（不要加工成需求文档）。" },
        title: { type: "string", description: "项目群标题（可选，20 字以内）。" },
      },
    },
  },
  {
    name: "goal_propose_brief",
    label: "提交实施方案",
    description:
      "CEO 专用：采访对齐后，把实施方案写成卡片请用户确认。必须包含可量化指标（每个指标有 id、名称、方向、目标值、测法）、约束（禁区）与验收标准，以及摘要。用户确认前不能开始派活。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["summary", "metrics", "acceptance"],
      properties: {
        goalId: { type: "string", description: "目标 id（可省略，默认当前项目群的目标）。" },
        kind: { type: "string", enum: ["outcome", "maintain"], description: "目标类型：outcome 达成结果，maintain 维持现状（默认 outcome）。" },
        summary: { type: "string", description: "用一两句话说清这个目标要对齐成什么。" },
        metrics: {
          type: "array",
          description: "可量化指标（至少一项）。",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name", "target", "measure"],
            properties: {
              id: { type: "string", description: "指标标识（如 m1）；省略自动编号。" },
              name: { type: "string", description: "指标名称。" },
              unit: { type: "string", description: "单位（如 %、元、个、页）；默认「项」。" },
              direction: { type: "string", enum: ["gte", "lte", "eq", "range"], description: "方向：gte 不低于、lte 不高于、eq 等于、range 区间（默认 gte）。" },
              target: { description: "目标值：数字，direction=range 时为 [下限, 上限] 两元素数组。" },
              measure: { type: "string", description: "怎么测：口径、命令或数据来源。" },
              currentValue: { type: "number", description: "当前基线读数（已知时填写）。" },
            },
          },
        },
        constraints: { type: "array", items: { type: "string" }, description: "禁区与约束（不能碰什么、不能怎么做）。" },
        acceptance: { type: "string", description: "验收标准：什么情况下算完成。" },
        inspection: {
          type: "object",
          additionalProperties: false,
          required: ["cadenceMinutes"],
          properties: { cadenceMinutes: { type: "number", description: "巡检节奏（分钟）。" } },
        },
        note: { type: "string", description: "给用户看的补充说明（可选）。" },
      },
    },
  },
  {
    name: "goal_propose_plan",
    label: "提交实施方案",
    description:
      "CEO 专用（目标首页对话）：和目标对齐清楚后调用，给出一份实施方案（要做什么、分几步、预算估算），以卡片请用户点「确认并开项目」。确认前不会创建项目群；用户确认的那一刻才开项目。每个会话只保留最新一份待确认方案。预算不在第一轮对齐里谈：先在对话里把目标（做成什么、现状、资源）问清楚，再估方案和预算。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["title", "summary", "steps"],
      properties: {
        title: { type: "string", description: "项目名（20 字以内，如「直播间涨粉」）。" },
        intent: { type: "string", description: "用户的一句话目标原话（可省略，默认取最近一条用户消息）。" },
        summary: { type: "string", description: "用一两句话说清这个目标对齐成了什么。" },
        kind: { type: "string", enum: ["outcome", "maintain"], description: "目标类型：outcome 达成结果，maintain 维持现状（默认 outcome）。" },
        metrics: {
          type: "array",
          description: "可量化指标（至少一项）。",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name", "target", "measure"],
            properties: {
              id: { type: "string", description: "指标标识（如 m1）；省略自动编号。" },
              name: { type: "string", description: "指标名称。" },
              unit: { type: "string", description: "单位（如 %、元、个、页）；默认「项」。" },
              direction: { type: "string", enum: ["gte", "lte", "eq", "range"], description: "方向：gte 不低于、lte 不高于、eq 等于、range 区间（默认 gte）。" },
              target: { description: "目标值：数字，direction=range 时为 [下限, 上限] 两元素数组。" },
              measure: { type: "string", description: "怎么测：口径、命令或数据来源。" },
              currentValue: { type: "number", description: "当前基线读数（已知时填写）。" },
            },
          },
        },
        constraints: { type: "array", items: { type: "string" }, description: "禁区与约束（可选）。" },
        acceptance: { type: "string", description: "验收标准（可选，默认用 summary）。" },
        steps: {
          type: "array",
          items: { type: "string" },
          description: "实施方案的步骤，3–6 条，每条一句话（做什么、什么时候做完）。",
        },
        budget: {
          type: "object",
          additionalProperties: false,
          properties: {
            items: {
              type: "array",
              description: "预算估算分项（如投流推广、道具样品、软件订阅）。",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["label", "amountCny"],
                properties: {
                  label: { type: "string", description: "分项名称。" },
                  amountCny: { type: "number", description: "金额（元）。" },
                },
              },
            },
            note: { type: "string", description: "预算说明（如「预估，可调整」）。" },
          },
        },
        note: { type: "string", description: "给用户看的补充说明（可选）。" },
      },
    },
  },
  {
    name: "goal_create_task",
    label: "创建项目任务",
    description:
      "CEO 专用：把已确认的目标拆成一条任务（要做什么写在 brief 里）。目标在对齐中或已暂停时不能创建。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["title", "brief"],
      properties: {
        goalId: { type: "string" },
        title: { type: "string", description: "任务标题（1–160 字）。" },
        brief: { type: "string", description: "任务说明：交付物、边界与约束。" },
      },
    },
  },
  {
    name: "goal_assign",
    label: "指派执行 Bot",
    description:
      "CEO 专用：把一个待分配任务指派给某个执行 Bot（开会话里拉它进项目群并唤醒它先出实施方案）。指派前先看成员名单，选最合适的执行 Bot；不能指派给 CEO 自己。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["taskId", "botId"],
      properties: {
        goalId: { type: "string" },
        taskId: { type: "string" },
        botId: { type: "string", description: "执行 Bot 的 id。" },
        reason: { type: "string", description: "为什么选它（可选，写进群内系统提示）。" },
      },
    },
  },
  {
    name: "goal_review_plan",
    label: "预审执行方案",
    description:
      "CEO 专用：对执行 Bot 提交的方案给出推荐意见（approve 建议批准 / revise 建议修改 / reject 建议拒绝）和不超过两句的理由，系统会出方案卡由用户做最终决定。偏好只能作提示，不是规则。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["planId", "recommendation", "note"],
      properties: {
        planId: { type: "string" },
        recommendation: { type: "string", enum: ["approve", "revise", "reject"] },
        note: { type: "string", description: "给用户的推荐说明（不超过两句，1000 字以内）。" },
        preferenceNote: { type: "string", description: "如引用了审批偏好，最多一句提示（可选）。" },
      },
    },
  },
  {
    name: "goal_request_recruit",
    label: "申请招募新 Bot",
    description:
      "CEO 专用：现有 Bot 都不合适时，向用户申请招募一个新执行 Bot。必须写清需求、为什么现有 Bot 不合适、已经尝试过哪些替代，以及拟建 Bot 的名称、角色、描述与人设。招募是最后手段。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["need", "whyExistingUnsuitable", "triedExistingAlternatives", "proposedBot"],
      properties: {
        goalId: { type: "string" },
        need: { type: "string", description: "项目需要什么样的能力。" },
        whyExistingUnsuitable: { type: "string", description: "为什么现有的 Bot 都不合适。" },
        triedExistingAlternatives: { type: "string", description: "已经尝试过哪些现有替代方案。" },
        proposedBot: {
          type: "object",
          additionalProperties: false,
          required: ["name", "role"],
          properties: {
            name: { type: "string", description: "拟建 Bot 名称。" },
            role: { type: "string", description: "拟建 Bot 的角色。" },
            description: { type: "string", description: "一句话说明它的职责。" },
            identity: { type: "string", description: "人设与工作方式。" },
            skills: { type: "array", items: { type: "string" }, description: "建议具备的技能。" },
            budgetCny: { type: "number", description: "建议给它的预算（元，可选）。" },
          },
        },
      },
    },
  },
  {
    name: "goal_record_acceptance",
    label: "验收并记录复测",
    description:
      "CEO 专用：执行 Bot 提交证据后，你必须用只读方法独立复测一次（不能只看它给的数字），再调用本工具记录复测读数 recheckValue、复测方法 recheckMethod、原始输出 recheckExcerpt 与结论 pass。打回时在 reworkRequest 里写清具体要改什么；连续打回满 3 次系统会自动升级。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["taskId", "pass", "recheckValue", "recheckMethod", "recheckExcerpt"],
      properties: {
        taskId: { type: "string" },
        pass: { type: "boolean", description: "是否通过验收。" },
        recheckValue: { type: "number", description: "你独立复测得到的指标读数。" },
        recheckMethod: { type: "string", description: "你用的复测方法（命令、数据来源）。" },
        recheckExcerpt: { type: "string", description: "复测的原始输出摘录。" },
        recheckSummary: { type: "string", description: "复测摘要（可选）。" },
        evidenceIds: { type: "array", items: { type: "string" }, description: "采信的证据 id（可选，默认采信执行 Bot 提交的全部证据）。" },
        note: { type: "string", description: "备注（可选）。" },
        reworkRequest: { type: "string", description: "打回时要求执行 Bot 修改的具体内容。" },
      },
    },
  },
  {
    name: "goal_request_escalation",
    label: "申请升级给用户",
    description:
      "CEO 专用：任务遇到需要用户拍板的问题（连续打回、超期、复测不符、范围变更等）时，把任务升级为待用户决定，并写明原因。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["taskId", "reason"],
      properties: {
        taskId: { type: "string" },
        reason: { type: "string", description: "为什么需要用户决定（1000 字以内）。" },
        goalId: { type: "string" },
      },
    },
  },
  {
    name: "goal_report",
    label: "撰写项目汇报",
    description:
      "把项目进展写成汇报卡发到项目群：title 加若干行 lines。CEO 或执行 Bot 都可以调用。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["lines"],
      properties: {
        title: { type: "string", description: "汇报标题（默认「项目汇报」）。" },
        lines: { type: "array", items: { type: "string" }, description: "汇报正文，一行一条。" },
        taskId: { type: "string", description: "关联的任务 id（可选）。" },
        goalId: { type: "string" },
      },
    },
  },
  {
    name: "goal_write_preferences",
    label: "归纳审批偏好",
    description:
      "CEO 专用：从已发生的审批决定里归纳可复用的偏好（不是规则，只影响推荐与预审提示）。每条偏好都要有至少 2 条决定依据 evidenceDecisionIds，遵守门槛：累计至少 5 个决定才归纳。偏好总开关关闭时不可写入。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["items"],
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["text", "scope", "evidenceDecisionIds"],
            properties: {
              text: { type: "string", description: "偏好正文：以后遇到类似情况怎么推荐。" },
              scope: { type: "string", enum: PREFERENCE_SCOPE_ENUM, description: "适用范围。" },
              evidenceDecisionIds: { type: "array", items: { type: "string" }, description: "支撑这条偏好的审批决定 id（至少 2 个）。" },
            },
          },
        },
      },
    },
  },
  {
    name: "goal_get_task",
    label: "读取任务详情",
    description:
      "执行 Bot 专用：读取自己当前任务的详情、实施方案、已批准方案（含动作清单与必须停下问用户的情形）、项目待办、最近一次打回意见与已提交证据。被指派或唤醒后先调用它。",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        taskId: { type: "string", description: "任务 id（可省略，默认当前运行绑定的任务）。" },
      },
    },
  },
  {
    name: "goal_submit_plan",
    label: "提交实施方案",
    description:
      "执行 Bot 专用：先只读勘察，再用本工具提交实施方案：做什么（步骤、触及范围）、动作清单（每项工具、动作类型、目标路径、风险、预算）、风险与回滚、可量化最终目标（必须与实施方案同指标、同测法、同目标值）、全部预算报价与依据、预计轮次、期限天数、检查点、会停下问用户的情况。用户批准前不要做任何写操作。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["what", "actions", "risk", "objective", "budget", "durationDays"],
      properties: {
        taskId: { type: "string", description: "任务 id（可省略，默认当前运行绑定的任务）。" },
        what: {
          type: "object",
          additionalProperties: false,
          required: ["steps", "touches"],
          properties: {
            steps: { type: "array", items: { type: "string" }, description: "执行步骤。" },
            touches: { type: "array", items: { type: "string" }, description: "会触及的文件、目录或系统范围。" },
          },
        },
        actions: {
          type: "array",
          description: "动作清单：方案被批准后，清单内的可逆动作可以不再逐项确认直接执行。",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["tool", "kind", "target", "risk"],
            properties: {
              id: { type: "string", description: "动作编号（如 a1）；省略自动编号。" },
              tool: { type: "string", description: "工具名（如 exec、write、edit）。" },
              kind: { type: "string", enum: ACTION_KIND_ENUM, description: "动作类型。" },
              target: { type: "string", description: "动作目标（给人看的路径、命令摘要或网址）。" },
              canonicalTargets: { type: "array", items: { type: "string" }, description: "规范化绝对路径/目标列表，用于与运行时调用比对。" },
              risk: { type: "string", enum: RISK_ENUM, description: "风险等级。" },
              budgetCny: { type: "number", description: "这一项动作的预计花费（元，可选）。" },
            },
          },
        },
        risk: {
          type: "object",
          additionalProperties: false,
          required: ["reversible", "backups", "rollback"],
          properties: {
            reversible: { type: "boolean", description: "是否可逆。" },
            backups: { type: "array", items: { type: "string" }, description: "需要做哪些备份。" },
            rollback: { type: "string", description: "出问题时怎么回滚。" },
          },
        },
        objective: {
          type: "object",
          additionalProperties: false,
          required: ["metricId", "statement", "target", "measure", "howToProve"],
          properties: {
            metricId: { type: "string", description: "实施方案里的指标 id（必须一致）。" },
            statement: { type: "string", description: "一句话说明最终目标。" },
            target: { description: "目标值（数字；实施方案 direction=range 时为 [下限, 上限]）。" },
            measure: { type: "string", description: "测量方法（与实施方案同测法）。" },
            howToProve: { type: "string", description: "做完后拿什么证明。" },
          },
        },
        budget: {
          type: "object",
          additionalProperties: false,
          required: ["quotedCny", "basis", "estimatedRuns"],
          properties: {
            quotedCny: { type: "number", description: "完成整个任务的费用报价（元），必须给出数字。" },
            basis: { type: "string", description: "报价依据。" },
            estimatedRuns: { type: "number", description: "预计要跑多少轮。" },
          },
        },
        durationDays: { type: "number", description: "预计完成所需天数。" },
        checkpoints: { type: "array", items: { type: "string" }, description: "检查点（可选）。" },
        stopAndAsk: { type: "array", items: { type: "string" }, description: "哪些情况必须停下来问用户。" },
      },
    },
  },
  {
    name: "goal_create_todos",
    label: "创建项目待办",
    description:
      "执行 Bot 专用：方案已批准后，把任务拆成若干待办（只属于本项目，出现在项目群里）。items 每条有 title 与可选的 notes。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["items"],
      properties: {
        taskId: { type: "string" },
        items: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["title"],
            properties: {
              title: { type: "string", description: "待办标题（1–240 字）。" },
              notes: { type: "string", description: "备注（可选）。" },
            },
          },
        },
      },
    },
  },
  {
    name: "goal_request_action",
    label: "申请动作授权",
    description:
      "执行 Bot 专用：要做一个不在已批准方案里的动作、或方案没写清的动作时，先调用本工具在项目群发出动作确认卡，等用户授权后再执行；不要直接调用工具硬做。写清动作类型 kind、摘要 summary、工具名 tool、目标 targets 与参数 params。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "summary"],
      properties: {
        taskId: { type: "string" },
        kind: { type: "string", enum: ACTION_KIND_ENUM, description: "动作类型。" },
        summary: { type: "string", description: "给用户看的动作摘要（500 字以内）。" },
        tool: { type: "string", description: "要调用的工具名（可选）。" },
        targets: { type: "array", items: { type: "string" }, description: "动作目标列表（路径或目标）。" },
        params: { type: "object", description: "动作参数（可选）。" },
        canonicalTargets: { type: "array", items: { type: "string" }, description: "规范化目标（可选）。" },
        budgetImpactCny: { type: "number", description: "对预算的影响（元，可选）。" },
      },
    },
  },
  {
    name: "goal_submit_evidence",
    label: "提交验收证据",
    description:
      "执行 Bot 专用：任务做完后，把证据（指标读数、命令与原始输出、文件、截图、日志）提交给 CEO 验收。每条证据都要有摘要 summary、方法 method 与原始输出摘录 rawOutputExcerpt；metric 类证据还要有数值 value。提交后任务进入待验收，CEO 会独立复测。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["items"],
      properties: {
        taskId: { type: "string" },
        items: {
          type: "array",
          description: "证据列表（至少一条）。",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["kind", "summary", "method", "rawOutputExcerpt"],
            properties: {
              kind: { type: "string", enum: ["metric", "file", "command", "screenshot", "log"], description: "证据类型。" },
              summary: { type: "string", description: "这条证据说明了什么（500 字以内）。" },
              method: { type: "string", description: "怎么得到的：命令、数据来源或步骤。" },
              rawOutputExcerpt: { type: "string", description: "原始输出摘录（不要只写结论）。" },
              metricId: { type: "string", description: "对应的实施方案指标 id（metric 类建议填写）。" },
              value: { type: "number", description: "指标读数（kind=metric 时必填）。" },
              rawOutputPath: { type: "string", description: "原始输出文件的保存位置（可选）。" },
              rawOutputDigest: { type: "string", description: "原始输出摘要/校验值（可选）。" },
              path: { type: "string", description: "证据文件路径（文件/截图类可选）。" },
              reproducible: { type: "boolean", description: "是否可以复现（默认 true）。" },
            },
          },
        },
      },
    },
  },
];

/* ------------------------------- registration ------------------------------- */

export function registerGoalGuard(api, target, token) {
  const policyEndpoint = new URL("/api/kernel/goal-policy", target);
  const actionEndpoint = new URL("/api/kernel/goal-action", target);
  const toolEndpoint = new URL("/api/kernel/goal-tool", target);

  const post = async (endpoint, body, timeoutMs) => {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(typeof result.error === "string" && result.error ? result.error : `HTTP ${response.status}`);
    }
    return result;
  };

  api.on("before_tool_call", async (event, context) => {
    const sessionKey = typeof context?.sessionKey === "string" ? context.sessionKey : "";
    if (!isGroupSession(sessionKey)) return undefined;
    const toolName = typeof event?.toolName === "string" ? event.toolName : "";
    // Goal tools and tool discovery never need a policy round-trip.
    if (isGoalToolName(toolName) || toolName === "tool_search" || toolName === "tool_describe") {
      return undefined;
    }
    const agentId = typeof context?.agentId === "string" ? context.agentId : "";
    if (!agentId) {
      return { block: true, blockReason: "目标会话身份缺失，无法确认权限，已阻止本次工具调用。" };
    }
    const runId = typeof context?.runId === "string" ? context.runId : typeof event?.runId === "string" ? event.runId : "";
    const params = plainObject(event?.params);
    const call = classifyGoalCall({
      toolName,
      params,
      ...(Array.isArray(event?.derivedPaths) ? { derivedPaths: event.derivedPaths } : {}),
    });

    let policy;
    try {
      policy = await post(
        policyEndpoint,
        {
          sessionKey,
          agentId,
          runId,
          toolName,
          call: { tool: call.tool, kind: call.kind, canonicalTargets: call.canonicalTargets },
          params,
        },
        POLICY_TIMEOUT_MS,
      );
    } catch {
      // Fail closed: without a policy answer the call is not allowed.
      return { block: true, blockReason: POLICY_UNAVAILABLE };
    }
    if (!policy || policy.goal !== true) return undefined;
    const decision = plainObject(policy.decision);
    const route = typeof decision.route === "string" ? decision.route : "";

    if (route === "allow") return undefined;

    const actionBody = {
      sessionKey,
      agentId,
      runId,
      call: { tool: call.tool, kind: call.kind, canonicalTargets: call.canonicalTargets },
      params,
      callDigest: typeof policy.callDigest === "string" ? policy.callDigest : undefined,
      decision,
    };

    if (route === "allow_proxy" || route === "allow_ticket") {
      let outcome;
      try {
        outcome = await post(actionEndpoint, actionBody, ACTION_TIMEOUT_MS);
      } catch {
        return { block: true, blockReason: ACTION_UNAVAILABLE };
      }
      if (outcome && outcome.cancel === true) {
        return {
          block: true,
          blockReason: route === "allow_ticket" ? TICKET_GONE : blockReasonFor(decision),
        };
      }
      return undefined;
    }

    if (route === "require_user" || route === "block") {
      try {
        await post(actionEndpoint, actionBody, ACTION_TIMEOUT_MS);
      } catch {
        // The host records the card / cancels the run; even if reporting fails the call
        // must not proceed.
      }
      return { block: true, blockReason: blockReasonFor(decision) };
    }

    // Unknown route: fail closed.
    return { block: true, blockReason: POLICY_UNAVAILABLE };
  });

  for (const tool of GOAL_TOOLS) {
    api.registerTool(
      {
        contextVersion: 2,
        create(context) {
          if (!context.agentId || !context.sessionKey || !context.runId) return null;
          const group = isGroupSession(context.sessionKey);
          if (!group) {
            const ceoHome = isCeoHomeContext(context);
            if (!ceoHome || tool.name !== "goal_propose_plan") return null;
          }
          return {
            name: tool.name,
            label: tool.label,
            description: tool.description,
            parameters: tool.parameters,
            async execute(toolCallId, args, signal) {
              context.assertInvocationCurrent();
              const response = await fetch(toolEndpoint, {
                method: "POST",
                redirect: "error",
                signal: signal
                  ? AbortSignal.any([signal, AbortSignal.timeout(TOOL_TIMEOUT_MS)])
                  : AbortSignal.timeout(TOOL_TIMEOUT_MS),
                headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
                body: JSON.stringify({
                  tool: tool.name,
                  args: plainObject(args),
                  toolCallId,
                  agentId: context.agentId,
                  sessionKey: context.sessionKey,
                  runId: context.runId,
                }),
              });
              const result = await response.json().catch(() => ({}));
              context.assertInvocationCurrent();
              if (!response.ok) throw new Error(result.error ?? "目标操作失败");
              return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
            },
          };
        },
      },
      { name: tool.name, workspaceAccess: false },
    );
  }
}

export { GOAL_TOOL_NAMES };
