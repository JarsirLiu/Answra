/**
 * 内置新标签页：作为 WebContentsView 的初始页面，提供 Bing 搜索与常用站点入口。
 * 用 data URL 避免打包额外静态资源；页面无脚本，不读取任何本地数据。
 */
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
    width: min(720px, 84%);
    border-radius: 28px;
    overflow: hidden;
    background: #fff;
    box-shadow: 0 8px 28px rgba(0, 0, 0, .22);
  }
  .search input {
    flex: 1;
    min-width: 0;
    height: 56px;
    padding: 0 22px;
    border: 0;
    outline: 0;
    color: #1f2933;
    background: transparent;
    font-size: 16px;
  }
  .search button {
    width: 92px;
    border: 0;
    color: #fff;
    background: #2b6cd4;
    font-size: 22px;
    cursor: pointer;
  }
  .shortcuts {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 24px;
    width: min(880px, 92%);
    margin-top: 44px;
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
    width: 56px;
    height: 56px;
    border-radius: 15px;
    background: rgba(255, 255, 255, .92);
    color: #24507a;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 23px;
    font-weight: 600;
    box-shadow: 0 4px 14px rgba(0, 0, 0, .18);
    transition: transform .12s ease, background .12s ease;
  }
  .shortcut:hover .tile { background: #fff; transform: translateY(-2px); }
  .shortcut span.label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  @media (prefers-reduced-motion: reduce) { .tile { transition: none; } }
</style>
</head>
<body>
  <form class="search" action="https://www.bing.com/search" method="get">
    <input name="q" type="search" placeholder="搜索网页" aria-label="搜索网页" autocomplete="off">
    <button type="submit" aria-label="搜索">&#128269;</button>
  </form>
  <nav class="shortcuts" aria-label="常用站点">
    <a class="shortcut" href="https://github.com/"><span class="tile">G</span><span class="label">GitHub</span></a>
    <a class="shortcut" href="https://www.zhihu.com/"><span class="tile">知</span><span class="label">知乎</span></a>
    <a class="shortcut" href="https://www.bing.com/"><span class="tile">B</span><span class="label">必应</span></a>
    <a class="shortcut" href="https://www.taobao.com/"><span class="tile">淘</span><span class="label">淘宝</span></a>
    <a class="shortcut" href="https://www.jd.com/"><span class="tile">京</span><span class="label">京东</span></a>
    <a class="shortcut" href="https://www.baidu.com/"><span class="tile">百</span><span class="label">百度</span></a>
    <a class="shortcut" href="https://zh.wikipedia.org/"><span class="tile">维</span><span class="label">维基</span></a>
    <a class="shortcut" href="https://developer.mozilla.org/zh-CN/"><span class="tile">MD</span><span class="label">MDN</span></a>
  </nav>
</body>
</html>`;

/** 新标签页的完整 data URL；内部导航使用，不经过用户输入的 URL 校验。 */
export const BROWSER_NEW_TAB_URL = `data:text/html;charset=utf-8,${encodeURIComponent(NEW_TAB_HTML)}`;

/** 新标签页没有可展示的地址；地址栏与标签事实都返回空字符串。 */
export function displayBrowserUrl(url: string): string {
  return url === BROWSER_NEW_TAB_URL ? "" : url;
}
