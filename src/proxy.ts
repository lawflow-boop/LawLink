import { withAuth } from "next-auth/middleware";

/**
 * 全站默认要求登录。
 * `matcher` 显式排除 /login、/api/auth/*、静态资源等公开路径。
 */
export default withAuth({
  pages: {
    signIn: "/login"
  }
});

export const config = {
  matcher: [
    /*
     * 匹配所有路径，但排除：
     *   /login            登录页本身
     *   /api/auth         NextAuth 路由
     *   /api/health       健康检查
     *   /api/ready        数据库 readiness（供容器 healthcheck）
     *   /api/calendar     v0.50 ICS 日历订阅（token 即凭证，日历客户端无 cookie）
 *   /manifest.webmanifest、/sw.js、/offline  PWA 安装与离线壳
     *   /_next/*          Next 内部资源（含 HMR websocket）
     *   静态文件（.png .ico .svg 等）
     */
    "/((?!login(?:/|$)|api/auth(?:/|$)|api/(?:health|ready)(?:/|$)|api/calendar(?:/|$)|(?:offline|manifest\\.webmanifest|sw\\.js)(?:/|$)|_next(?:/|$)|favicon\\.ico$|.*\\.(?:png|jpg|jpeg|svg|gif|webp|ico)).*)"
  ]
};
