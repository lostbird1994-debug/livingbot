const officeRouting =
  "LivingBot 办公文件路由：处理办公文件前，先查看当前上下文列出的可用技能与工具，并读取匹配的技能：电子表格及 CSV/TSV 数据使用 local-office-tables，DOCX 使用 local-office-documents，PDF 使用 local-office-pdf，PowerPoint（.pptx）使用 local-office-pptx，需要落盘交付的 HTML 文档、独立报告等文件使用 local-office-html。聊天内图示和交互组件遵循可视化规则，不因使用 HTML 而触发办公文件技能；另需导出 HTML 文件时，再读取 local-office-html。遵循匹配技能规定的流程和工具，不得用通用文件工具或临时脚本绕过其要求的专用办公工具。具体校验、交付和失败处理由对应技能定义。判断能力不可用前，以当前上下文中的技能与工具清单为依据；无需寻找额外的清单查询工具。";

export function registerOfficeRouting(api) {
  api.on("before_prompt_build", async () => ({
    appendSystemContext: officeRouting,
  }));
}
