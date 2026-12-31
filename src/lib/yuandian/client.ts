/**
 * 元典开放平台 HTTP 客户端共用错误类型（server-side only）
 *
 * 企业信息 API（lib/yuandian/enterprise.ts）与管理后台共用。
 */

export class YuandianNotConfiguredError extends Error {
  constructor() {
    super("元典 API 未配置，请先到 管理后台 → AI 与元典 填写元典 API key");
    this.name = "YuandianNotConfiguredError";
  }
}

export class YuandianApiError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
    this.name = "YuandianApiError";
  }
}
