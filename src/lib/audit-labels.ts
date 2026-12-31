/** 审计列表使用中文；原始代码保留在技术详情中供排障。 */
const targetLabels: Record<string, string> = {
  Reimbursement: "报销单", Announcement: "公告", Approval: "审批", ArchiveRecord: "归档记录", AuditLog: "审计日志",
  Backup: "备份", Billing: "结算单", Client: "客户", ConflictCheck: "冲突检索", Contact: "联系人",
  Cron: "定时任务", CustomFieldDef: "自定义字段", Deadline: "期限", Document: "材料",
  DocumentFolder: "材料目录", DocumentTemplate: "文书模板", ExpressTracking: "快递跟踪",
  ExternalContact: "外部联系人", FeeEntry: "收付记录", FirmFile: "律所文书", Hearing: "开庭",
  Intake: "收案", InvoiceRequest: "开票申请", Matter: "案件", MatterList: "案件列表",
  MatterProcedure: "案件程序", MatterStage: "案件阶段", Note: "跟进记录", Party: "当事人",
  PreservationCase: "保全案件", PreservationProperty: "保全财产", Report: "报告", SealRequest: "用章申请",
  SmsMessage: "法院短信", StageTemplate: "阶段模板", SystemSetting: "系统设置", Task: "事项",
  Team: "律师团队", User: "用户", BuiltinRole: "内置角色", RoleDefinition: "自定义角色",
  Engagement: "委托",
  // 第七轮体检：补齐缺失对象标签（缺失时审计页显示「其他对象」）
  ArchiveBorrowRequest: "案卷借阅申请", CommissionSettlement: "分成结算", DeadlineRule: "期限规则",
  FeeEntryList: "收付记录列表", FinanceCorrection: "财务更正", Holiday: "放假安排",
  Payment: "实收", Receivable: "应收", ReminderDelivery: "提醒送达台账",
  UserIdentityDocument: "人员证件资料", ServiceEvent: "文书送达事件"
};
const words: Record<string, string> = {
  RESCHEDULE:"改期",FORM: "表单", TRIAGE: "代收转交", FOLLOWUP: "催办",
  ACCEPT: "承接", AGREE: "同意", COORDINATION: "所内协调",
  REIMBURSE:"报销", REVERSE:"冲销",
  READ: "只读", GRANT: "授权", REVOKE: "撤销",
  BUILTIN: "内置", ROLE: "角色", PRESENTATION: "显示资料", DEFINITION: "定义",
  IDENTITY: "身份信息", CORRECT: "更正", SELF: "本人",
  AI: "智能辅助", ALL: "全部", ANNOUNCEMENT: "公告", APPROVAL: "审批", APPROVE: "批准", APPROVED: "已批准",
  ARCHIVE: "归档", ATTACHMENT: "附件", ATTACHMENTS: "附件", AUDIT: "审计", AUTHORIZATION: "授权",
  AUTO: "自动", AVATAR: "头像", BACKFILL: "回填", BACKUP: "备份", BASIC: "基本信息", BATCH: "批量",
  BILLING: "结算单", BIND: "关联", CALENDAR: "日历订阅", CANCELLED: "已取消", CASE: "案件",
  CHECK: "检查", CLASSIFY: "分类", CLEAR: "清除", CLIENT: "客户", CLOSE: "结案", COMMISSION: "分成",
  COMPLETE: "完成", CONCLUSION: "结论", CONFLICT: "冲突", CONTACT: "联系人", CONVERT: "转正式案件",
  CREATE: "创建", CRON: "定时任务", CUSTOM: "自定义", DATABASE: "数据库", DEADLINE: "期限",
  DECLINE: "不接案", DECLINED: "不接案", DELETE: "删除", DETAIL: "详情", DOCUMENT: "材料",
  DOWNLOAD: "下载", DUE: "到期", ENTRY: "条目", ENTERPRISE: "企业", EXPIRED: "已过期", EXPORT: "导出",
  EXPRESS: "快递", EXTERNAL: "外部", EXTRACT: "提取", FAILED: "失败", FEE: "收付", FIELD: "字段",
  FILE: "文件", FILING: "立案", FIRM: "律所", FOLDER: "目录", GENERATE: "生成", GROUP: "权限组",
  HARD: "永久", HEARING: "开庭", HIDE: "隐藏", HOLD: "暂停", IMPORT: "导入", INFO: "信息",
  INTAKE: "收案", INVOICE: "开票", ISSUED: "已开具", KEY: "密钥", LEGACY: "历史申请", LINK: "关联",
  LOGIN: "登录", LOGOUT: "退出登录", MARK: "标记", MATCH: "匹配", MATTER: "案件", MATTERS: "案件",
  MOVE: "移动", NEEDS: "需要", NOTE: "跟进记录", NUMBER: "编号", OCR: "文字识别", OVERDUE: "逾期",
  PARSE: "解析", PARTY: "当事人", PERMISSION: "权限", PLAN: "方案", PRESERVATION: "保全",
  PREVIEW: "预览", PROCEDURE: "程序", PROCESSED: "已处理", PROFILE: "资料", PROPERTY: "财产",
  PURPOSE: "事项", PUSH: "推送", REFRESH: "刷新", REGENERATE: "重新生成", REJECT: "驳回", REJECTED: "已驳回",
  REMINDER: "提醒", REMOVE: "移除", RENAME: "重命名", REOPEN: "重新开启", REPLACE: "替换",
  REPORT: "报告", REQUEST: "申请", RESUBMIT: "重新提交", RETENTION: "保留", REVIEW: "审查",
  REVISION: "补正", RUN: "执行", SAVE: "保存", SCAN: "扫描", SEAL: "用章", SEARCH: "检索",
  SET: "设置", SETTINGS: "设置", SMS: "短信", STAGE: "阶段", STAMP: "盖章回填", STAMPED: "已盖章",
  STATUS: "状态", SUBMIT: "提交", SUMMARY: "摘要", TASK: "事项", TEAM: "团队", TEMPLATE: "模板",
  TOGGLE: "启停", TOGGLES: "开关", TOKEN: "订阅凭证", UNBIND: "解除关联", UPDATE: "更新",
  UPLOAD: "上传", USER: "用户", VALUES: "内容", VECTOR: "语义索引", VIEW: "查看", WEBHOOK: "群机器人",
  WEEKLY: "周报", WORKFLOW: "工作流", YUANDIAN: "元典", ADD: "添加", CLEANUP: "历史清理",
  ENGAGEMENT: "委托", EVIDENCE: "证据", TERMINATE: "终止", ACTIVATE: "启用", SERVICE: "服务",
  ENFORCE: "强制", SKIP: "跳过", ESCALATION: "升级",
  // 第4步：文书送达事件与期限草稿
  EVENT: "送达事件", REGISTER: "登记", VOID: "作废", RECOMPUTE: "重算", RECHECK: "待复核", FLAG: "标记",
  DISMISS: "忽略", WITH: "关联", SUBMISSION: "提交事件", COMPANION: "配套待办",
  // 第七轮体检：auditActionLabel 要求 action 的每个词都已登记，缺一个整条即降级为
  // 「其他操作（详见技术详情）」。全仓 199 个 action 中 48 个命中该降级，其中含
  // 证件号/电话明文查看、财务更正、二次验证变更等敏感操作。以下为一次补齐的清单。
  ADJUST: "调整", ALLOCATION: "核销", AMENDMENT: "补充协议", BORROW: "借阅", BUNDLE: "卷宗包",
  CANCEL: "取消", CHECKOUT: "取件", CONDITION: "条件", CONFIRM: "确认", CONFIRMED: "已确认",
  CORRECTION: "更正", DESKTOP: "桌面连接器", DISABLE: "停用", DRAFT: "草稿", ENABLE: "启用",
  ENCRYPT: "加密", ENFORCED: "强制要求", FETCH: "拉取", FINANCE: "财务", FROM: "来自",
  HOLIDAY: "放假安排", ID: "证件号", INBOUND: "来件", ITEM: "条目", LEDGER: "台账",
  LIST: "清单", LOCKED: "已锁定", MERGE: "合并", MISSING: "缺失", NEW: "新增",
  NOTIFY: "通知", PHONE: "电话", PHOTO: "照片", POLICY: "制度", POST: "事后",
  REBIND: "重新绑定", RECEIVABLE: "应收", RECIPIENT: "接收人", RENDER: "渲染", RESET: "重置",
  RETURN: "归还", REVEAL: "查看明文", RULE: "规则", SAVED: "已保存", SCHEDULE: "日程",
  SIGN: "签署", TEXT: "正文", TOTP: "二次验证", VERSION: "版本", WAIVER: "豁免",
  // 2026-12-24 冲突放行复核：非同一主体认定、复核人指定、待复核队列查看
  NOT: "非", SAME: "同一", SUBJECT: "主体", REVIEWER: "复核人", QUEUE: "队列"
};
/** 整条覆盖：按词拼装读不顺的动作用固定中文 */
const actionOverrides: Record<string, string> = {
  USER_TEAM_UPDATE: "团队归属变更",
  USER_ACTIVATE: "激活账号", USER_DEACTIVATE: "禁用账号",
  USER_SYSTEM_ROLE_UPDATE: "系统管理资格变更", USER_ROLE_UPDATE: "岗位调整",
  USER_MANAGER_AUTHORIZATION_UPDATE: "行政职务调整", USER_CONFLICT_REVIEWER_UPDATE: "冲突复核资格调整",
  USER_LOGIN_UNLOCK: "解除登录锁定", USER_PASSWORD_RESET: "重置密码", USER_TOTP_ENFORCE: "双步验证要求变更",
  RESPONSIBILITY_HANDOVER_REQUIRED: "人员变动 · 待交接",
  REIMBURSE_POST: "报销 · 实付记账",
  REIMBURSE_RETURN: "报销 · 财务退回",
  // 第4步：文书送达事件与期限草稿
  SERVICE_EVENT_REGISTER: "文书送达 · 登记",
  SERVICE_EVENT_CORRECT: "文书送达 · 更正",
  SERVICE_EVENT_VOID: "文书送达 · 作废",
  SERVICE_EVENT_RECHECK_FLAG: "文书送达 · 待复核 · 标记",
  DEADLINE_DRAFT_CREATE: "期限 · 草稿 · 创建",
  DEADLINE_DRAFT_RECOMPUTE: "期限 · 草稿 · 重算",
  DEADLINE_DRAFT_DISMISS: "期限 · 草稿 · 忽略",
  DEADLINE_RECHECK_FLAG: "期限 · 待复核 · 标记",
  DEADLINE_COMPLETE_WITH_SUBMISSION: "期限 · 完成 · 关联提交事件",
  WORKFLOW_DEMO_CAUSE_FIX: "演示数据 · 案由更正",
  WORK_ITEM_ACCEPT: "事项 · 承接",
  WORK_ITEM_PROPOSE: "事项 · 发起交接",
  WORK_ITEM_DECLINE: "事项 · 退回交接",
  WORK_ITEM_RESCHEDULE: "事项 · 改期",
  WORK_ITEM_COMPLETE: "事项 · 办结",
  WORK_ITEM_CANCEL: "事项 · 取消",
  WORK_ITEM_REOPEN: "事项 · 重新办理",
  TASK_COMPANION_DATE: "事项 · 配套待办 · 节点改期",
  TASK_COMPANION_CREATE: "事项 · 配套待办 · 创建",
  TASK_COMPANION_REVIEW:"手续 · 来源变更复核",
  TASK_COMPANION_CLOSE: "事项 · 配套待办 · 核验关闭"
};
export function auditActionLabel(code: string): string {
  if (actionOverrides[code]) return actionOverrides[code];
  const parts = code.split("_");
  return parts.every(part => Object.hasOwn(words, part))
    ? parts.map(part => words[part]).join(" · ")
    : "其他操作（详见技术详情）";
}
export function auditTargetLabel(code: string | null | undefined): string {
  return code ? targetLabels[code] ?? "其他对象" : "—";
}
