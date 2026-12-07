import { BROWSER_SEARCH_BASE_URL } from "@answra/shared";

/**
 * 内置新标签页：作为 WebContentsView 的初始页面，提供 Bing 搜索与常用站点入口。
 * 用 data URL 避免打包额外静态资源；页面只有提交搜索的胶水脚本，不读取任何本地数据。
 */
const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path></svg>';

const SHORTCUTS = [
  ["G", "#2f6fed", "GitHub", "https://github.com/"],
  ["知", "#1772f6", "知乎", "https://www.zhihu.com/"],
  ["B", "#0b6bcb", "必应", "https://www.bing.com/"],
  ["淘", "#ff5000", "淘宝", "https://www.taobao.com/"],
  ["JD", "#e1251b", "京东", "https://www.jd.com/"],
  ["百", "#2932e1", "百度", "https://www.baidu.com/"],
  ["维", "#4a90d9", "维基", "https://zh.wikipedia.org/"],
  ["MD", "#000000", "MDN", "https://developer.mozilla.org/zh-CN/"],
] as const;

const SHORTCUT_HTML = SHORTCUTS.map(
  ([glyph, color, label, href]) =>
    `<a class="shortcut" href="${href}"><span class="tile" style="background:${color}">${glyph}</span><span class="label">${label}</span></a>`,
).join("");

const NEW_TAB_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>新标签页</title>
<style>
  html, body { margin: 0; width: 100%; height: 100%; }
  body {
    box-sizing: border-box;
    padding: 12vh 4% 4%;
    background: linear-gradient(160deg, #0c2948 0%, #21598a 55%, #8fb9d2 100%);
    color: #fff;
    font-family: "Segoe UI", "Microsoft YaHei", sans-serif;
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .search {
    display: flex;
    width: min(680px, 84%);
    height: 52px;
    border-radius: 26px;
    overflow: hidden;
    background: #fff;
    box-shadow: 0 10px 30px rgba(0, 0, 0, .22);
  }
  .search-field {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: center;
    gap: 12px;
    padding: 0 20px;
    color: #7a8694;
  }
  .search-field input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    outline: 0;
    color: #1f2933;
    background: transparent;
    font-size: 16px;
  }
  .search button {
    display: grid;
    width: 76px;
    flex: none;
    place-items: center;
    border: 0;
    color: #fff;
    background: #2b6cd4;
    cursor: pointer;
  }
  .search button:hover { background: #205bb8; }
  .shortcuts {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 26px;
    width: min(900px, 92%);
    margin-top: 46px;
  }
  .shortcut {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    width: 72px;
    color: #fff;
    text-decoration: none;
    font-size: 13px;
    text-align: center;
  }
  .tile {
    display: grid;
    width: 56px;
    height: 56px;
    place-items: center;
    border-radius: 15px;
    color: #fff;
    font-size: 22px;
    font-weight: 600;
    box-shadow: 0 4px 14px rgba(0, 0, 0, .2);
    transition: transform .12s ease;
  }
  .shortcut:hover .tile { transform: translateY(-2px); }
  .shortcut .label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @media (prefers-reduced-motion: reduce) { .tile { transition: none; } }
</style>
</head>
<body>
  <form class="search">
    <div class="search-field">${SEARCH_ICON}<input name="q" type="search" placeholder="搜索网页" aria-label="搜索网页" autocomplete="off"></div>
    <button type="submit" aria-label="搜索">${SEARCH_ICON}</button>
  </form>
  <nav class="shortcuts" aria-label="常用站点">${SHORTCUT_HTML}</nav>
  <script>
    // 主页搜索始终开新标签页，保留当前新标签页；主进程的 window-open 处理器负责建标签。
    // 搜索端点复用 shared 常量，避免地址栏与主页各写一份。
    document.querySelector(".search").addEventListener("submit", function (event) {
      event.preventDefault();
      var value = this.elements.q.value.trim();
      if (!value) return;
      window.open(${JSON.stringify(BROWSER_SEARCH_BASE_URL)} + encodeURIComponent(value), "_blank");
    });
  </script>
</body>
</html>`;

/** 新标签页的完整 data URL；内部导航使用，不经过用户输入的 URL 校验。 */
export const BROWSER_NEW_TAB_URL = `data:text/html;charset=utf-8,${encodeURIComponent(NEW_TAB_HTML)}`;

/**
 * 是否内置新标签页。不比对完整 data URL：Chromium 可能重新序列化百分号编码，
 * 字节不一致时地址栏会露出一整条 data URL。只按协议 + MIME 前缀判断，
 * 用户输入已被 `parseBrowserUrl` 限制为 http(s)，不会误判外部页面。
 */
export function isNewTabUrl(url: string): boolean {
  return url.startsWith("data:text/html");
}

/** 新标签页没有可展示的地址；地址栏与标签事实都返回空字符串。 */
export function displayBrowserUrl(url: string): string {
  return isNewTabUrl(url) ? "" : url;
}
