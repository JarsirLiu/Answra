import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ITEMS_DIR = path.join(ROOT, "docs/roadmap/items");
const ROADMAP_FILE = path.join(ROOT, "docs/roadmap/ROADMAP.md");
const PROPOSED_NOTES_DIR = path.join(ROOT, "docs/notes/proposed");
const ITEM_ID = /^RM-\d{4}$/;
const ITEM_FILE = /^(RM-\d{4})-([a-z0-9-]+)\.md$/;
const STATUSES = ["in-progress", "blocked", "planned", "idea", "done", "dropped"];
const STATUS_LABEL = {
  idea: "想法",
  planned: "待办",
  "in-progress": "在途",
  blocked: "阻塞",
  done: "已完成",
  dropped: "已放弃",
};
const CLOSED = new Set(["done", "dropped"]);
const STALE_DAYS = 21;

function git(args) {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function normalizeText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text || text === "null" || text === "~") return null;
  return text;
}

function normalizeId(value) {
  return normalizeText(value);
}

function normalizeList(value) {
  if (Array.isArray(value)) return value.map(normalizeText).filter(Boolean);
  const text = normalizeText(value);
  if (!text) return [];
  return text
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseScalar(raw) {
  const text = String(raw).trim();
  if (!text || text === "null" || text === "~") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^\d+$/.test(text)) return Number(text);
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    return text.slice(1, -1);
  }
  return text;
}

function parseFrontmatter(source) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) throw new Error('缺少 frontmatter（文件必须以 "---" 开始）');
  const data = {};
  let currentKey = null;
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const listItem = line.match(/^\s*-\s+(.*)$/);
    if (listItem && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      data[currentKey].push(parseScalar(listItem[1]));
      continue;
    }
    const entry = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!entry) continue;
    const [, key, raw] = entry;
    currentKey = key;
    const value = raw.trim();
    if (!value) {
      data[key] = null;
    } else if (value.startsWith("[") && value.endsWith("]")) {
      const inner = value.slice(1, -1).trim();
      data[key] = inner ? inner.split(",").map((item) => parseScalar(item.trim())) : [];
    } else {
      data[key] = parseScalar(value);
    }
  }
  return { data, body: source.slice(match[0].length) };
}

function section(body, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^##\\s+${escaped}\\s*$`, "m").exec(body);
  if (!match) return null;
  const rest = body.slice(match.index + match[0].length);
  const next = /^##\s+/m.exec(rest);
  return (next ? rest.slice(0, next.index) : rest).trim();
}

function progress(body) {
  const text = section(body, "进展") ?? "";
  const boxes = [...text.matchAll(/^\s*-\s+\[([ xX])\]\s+(.*)$/gm)];
  return {
    total: boxes.length,
    done: boxes.filter((match) => match[1].toLowerCase() === "x").length,
  };
}

function loadItems() {
  if (!existsSync(ITEMS_DIR)) return [];
  return readdirSync(ITEMS_DIR)
    .filter((name) => name.endsWith(".md") && !name.startsWith("_"))
    .sort()
    .map((filename) => {
      const fullPath = path.join(ITEMS_DIR, filename);
      const source = readFileSync(fullPath, "utf8");
      try {
        const { data, body } = parseFrontmatter(source);
        return { filename, fullPath, data, body, error: null };
      } catch (error) {
        return {
          filename,
          fullPath,
          data: {},
          body: "",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
}

function isDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());
}

function isSha(value) {
  return /^[0-9a-f]{7,40}$/i.test(value);
}

function isUrl(value) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
}

function commitExists(sha) {
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
      cwd: ROOT,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function loadCommits() {
  let output;
  try {
    output = git(["log", "--format=%H%x1f%aI%x1f%s%x1f%B%x1e"]);
  } catch {
    return [];
  }
  return output
    .split("\x1e")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [hash, date, subject, body = ""] = record.split("\x1f");
      const ids = new Set();
      for (const line of body.split(/\r?\n/)) {
        const match = line.match(/^Roadmap-Item:\s*(.+?)\s*$/i);
        if (!match) continue;
        for (const token of match[1].split(/[,\s]+/)) {
          if (ITEM_ID.test(token)) ids.add(token);
        }
      }
      return { hash, date, subject, ids: [...ids] };
    });
}

function buildActivity(commits) {
  const activity = new Map();
  for (const commit of commits) {
    for (const id of commit.ids) {
      if (!activity.has(id)) activity.set(id, []);
      activity.get(id).push(commit);
    }
  }
  for (const commitsForItem of activity.values()) {
    commitsForItem.sort((a, b) => b.date.localeCompare(a.date));
  }
  return activity;
}

function daysSince(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - date.getTime()) / 86_400_000));
}

function detectDependencyCycle(byId) {
  const state = new Map();
  const visit = (id) => {
    const current = state.get(id) ?? 0;
    if (current === 1) return id;
    if (current === 2) return null;
    state.set(id, 1);
    for (const dep of normalizeList(byId.get(id)?.data.depends)) {
      if (!byId.has(dep)) continue;
      const cycle = visit(dep);
      if (cycle) return cycle;
    }
    state.set(id, 2);
    return null;
  };
  for (const id of byId.keys()) {
    const cycle = visit(id);
    if (cycle) return cycle;
  }
  return null;
}

function analyze({ withGit = true } = {}) {
  const items = loadItems();
  const commits = withGit ? loadCommits() : [];
  const activity = buildActivity(commits);
  const errors = [];
  const warnings = [];
  const byId = new Map();
  const ids = new Set();

  for (const item of items) {
    if (item.error) {
      errors.push(`${item.filename}: ${item.error}`);
      continue;
    }
    const id = String(item.data.id ?? "");
    const fileMatch = item.filename.match(ITEM_FILE);
    if (!fileMatch) errors.push(`${item.filename}: 文件名须为 RM-XXXX-slug.md`);
    if (!ITEM_ID.test(id)) errors.push(`${item.filename}: id 须为 RM-XXXX`);
    if (fileMatch && fileMatch[1] !== id) {
      errors.push(`${item.filename}: 文件名 ID 与 frontmatter id 不一致`);
    }
    if (ids.has(id)) errors.push(`${item.filename}: id 重复 ${id}`);
    ids.add(id);
    if (id) byId.set(id, item);
    if (!normalizeText(item.data.title)) errors.push(`${item.filename}: 缺少 title`);
    if (!STATUSES.includes(item.data.status)) {
      errors.push(`${item.filename}: status 非法: ${item.data.status}`);
    }
    if (!isDate(item.data.updated)) {
      errors.push(`${item.filename}: updated 须为 YYYY-MM-DD`);
    }
  }

  for (const item of items) {
    if (item.error) continue;
    const id = item.data.id;
    const status = item.data.status;
    const parent = normalizeId(item.data.parent);
    const depends = normalizeList(item.data.depends);
    const ref = normalizeText(item.data.ref);
    const shipped = normalizeList(item.data.shipped);
    const external = normalizeText(item.data.external);

    if (parent && parent === id) errors.push(`${id}: parent 不能指向自己`);
    if (parent && !byId.has(parent)) errors.push(`${id}: parent 不存在: ${parent}`);
    for (const dep of depends) {
      if (dep === id) errors.push(`${id}: depends 不能指向自己`);
      if (!byId.has(dep)) errors.push(`${id}: depends 不存在: ${dep}`);
    }

    if (!section(item.body, "目标")) errors.push(`${id}: 缺少或空的“## 目标”`);
    const next = section(item.body, "下一步");
    if ((status === "in-progress" || status === "blocked") && !next) {
      errors.push(`${id}: ${status} 必须填写“## 下一步”`);
    }
    const blocker = section(item.body, "风险 / 阻塞");
    if (status === "blocked" && !blocker) {
      errors.push(`${id}: blocked 必须填写“## 风险 / 阻塞”`);
    }

    const checklist = progress(item.body);
    if (status === "done" && checklist.total > 0 && checklist.done < checklist.total) {
      errors.push(`${id}: 还有 ${checklist.total - checklist.done} 个进展项未勾选`);
    }

    if (status === "done") {
      if (shipped.length === 0 && !external) {
        errors.push(`${id}: done 需要 shipped SHA 或 external 链接`);
      }
      for (const sha of shipped) {
        if (!isSha(sha)) {
          errors.push(`${id}: shipped 不是合法 SHA: ${sha}`);
        } else if (withGit && !commitExists(sha)) {
          errors.push(`${id}: shipped 提交不存在: ${sha}`);
        }
      }
      for (const dep of depends) {
        const dependency = byId.get(dep);
        if (dependency && dependency.data.status !== "done") {
          errors.push(`${id}: 依赖 ${dep} 尚未 done`);
        }
      }
      if (ref?.startsWith("docs/notes/proposed/")) {
        warnings.push(`${id}: done 但 ref 仍指向 proposed Note: ${ref}`);
      }
      for (const child of items) {
        if (child.error) continue;
        if (normalizeId(child.data.parent) === id && !CLOSED.has(child.data.status)) {
          errors.push(`${id}: 父项 done 但子项 ${child.data.id} 仍是 ${child.data.status}`);
        }
      }
    }

    if (ref && !isUrl(ref)) {
      const target = path.resolve(ROOT, ref);
      const relative = path.relative(ROOT, target);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        errors.push(`${id}: ref 必须位于仓库内: ${ref}`);
      } else if (!existsSync(target)) {
        errors.push(`${id}: ref 指向的文件不存在: ${ref}`);
      }
    }

    const updatedDays = isDate(item.data.updated) ? daysSince(item.data.updated) : null;
    if (
      (status === "in-progress" || status === "blocked") &&
      updatedDays !== null &&
      updatedDays > STALE_DAYS
    ) {
      warnings.push(`${id}: 已 ${updatedDays} 天未更新 updated`);
    }

    if (status === "in-progress" && withGit && !activity.get(id)?.length) {
      warnings.push(`${id}: 在途但还没有 Roadmap-Item trailer 提交`);
    }
  }

  for (const id of byId.keys()) {
    const seen = new Set();
    let current = id;
    while (current) {
      if (seen.has(current)) {
        errors.push(`${id}: parent 形成环`);
        break;
      }
      seen.add(current);
      current = normalizeId(byId.get(current)?.data.parent);
      if (current && !byId.has(current)) break;
    }
  }

  const dependencyCycle = detectDependencyCycle(byId);
  if (dependencyCycle) errors.push(`depends 形成环: ${dependencyCycle}`);

  return { items, errors, warnings, activity };
}

function compareItems(a, b) {
  return String(a.data.id).localeCompare(String(b.data.id));
}

function escapeLinkText(value) {
  return String(value).replaceAll("[", "\\[").replaceAll("]", "\\]");
}

function renderItemLine(item) {
  const data = item.data;
  const checklist = progress(item.body);
  const parts = [
    `- **${STATUS_LABEL[data.status]}** [${data.id} ${escapeLinkText(data.title)}](items/${item.filename})`,
  ];
  if (data.milestone) parts.push(`\`${data.milestone}\``);
  if (checklist.total > 0) parts.push(`${checklist.done}/${checklist.total}`);
  if (data.parent) parts.push(`上级 ${data.parent}`);
  return parts.join(" · ");
}

function buildTree(items) {
  const byId = new Map(items.map((item) => [item.data.id, item]));
  const children = new Map();
  for (const item of items) {
    const parent = normalizeId(item.data.parent);
    const key = parent && byId.has(parent) ? parent : null;
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(item);
  }
  for (const list of children.values()) list.sort(compareItems);

  const lines = [];
  const seen = new Set();
  const visit = (parent, depth) => {
    for (const item of children.get(parent) ?? []) {
      if (seen.has(item.data.id)) continue;
      seen.add(item.data.id);
      const checklist = progress(item.body);
      const suffix = checklist.total > 0 ? ` · ${checklist.done}/${checklist.total}` : "";
      lines.push(
        `${"  ".repeat(depth)}- ${item.data.id} ${item.data.title} · ${STATUS_LABEL[item.data.status]}${suffix}`,
      );
      visit(item.data.id, depth + 1);
    }
  };
  visit(null, 0);
  return lines;
}

function buildRoadmap(items) {
  const validItems = items.filter((item) => !item.error);
  const grouped = new Map(STATUSES.map((status) => [status, []]));
  for (const item of validItems) {
    if (!grouped.has(item.data.status)) grouped.set(item.data.status, []);
    grouped.get(item.data.status).push(item);
  }
  for (const list of grouped.values()) list.sort(compareItems);

  const lines = [
    "# 功能路线图",
    "",
    "> 自动生成，请勿手改。修改 `docs/roadmap/items/` 后运行 `pnpm roadmap:render`。",
    "",
    "## 概览",
    "",
    "| 状态 | 数量 |",
    "| --- | ---: |",
  ];
  for (const status of STATUSES) {
    lines.push(`| ${STATUS_LABEL[status]} | ${grouped.get(status)?.length ?? 0} |`);
  }
  lines.push("");

  for (const status of STATUSES) {
    lines.push(`## ${STATUS_LABEL[status]}`, "");
    const group = grouped.get(status) ?? [];
    if (group.length === 0) {
      lines.push("暂无。", "");
      continue;
    }
    for (const item of group) lines.push(renderItemLine(item));
    lines.push("");
  }

  lines.push("## 分岔树", "");
  const tree = buildTree(validItems);
  if (tree.length === 0) lines.push("暂无。");
  else lines.push(...tree);
  lines.push("");
  return lines.join("\n");
}

function walkMarkdown(dir) {
  if (!existsSync(dir)) return [];
  const result = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...walkMarkdown(fullPath));
    else if (entry.name.endsWith(".md")) result.push(fullPath);
  }
  return result;
}

function unmappedProposedNotes(items) {
  const referenced = new Set(
    items
      .filter((item) => !item.error)
      .map((item) => normalizeText(item.data.ref))
      .filter((ref) => ref?.startsWith("docs/notes/proposed/")),
  );
  return walkMarkdown(PROPOSED_NOTES_DIR)
    .map((fullPath) => path.relative(ROOT, fullPath).replaceAll("\\", "/"))
    .filter((relative) => !referenced.has(relative))
    .sort();
}

function printErrorsAndWarnings(errors, warnings) {
  for (const error of errors) console.error(`✗ ${error}`);
  for (const warning of warnings) console.warn(`⚠ ${warning}`);
}

function report(result) {
  const { items, errors, warnings, activity } = result;
  const validItems = items.filter((item) => !item.error);
  console.log("功能路线图");
  console.log("==========");

  if (validItems.length === 0) {
    console.log('还没有路线图条目。运行 pnpm roadmap:new "<标题>" 创建第一条。');
    printErrorsAndWarnings(errors, warnings);
    if (errors.length) process.exitCode = 1;
    return;
  }

  const counts = new Map(STATUSES.map((status) => [status, 0]));
  for (const item of validItems)
    counts.set(item.data.status, (counts.get(item.data.status) ?? 0) + 1);
  console.log(
    STATUSES.map((status) => `${STATUS_LABEL[status]} ${counts.get(status) ?? 0}`).join(" · "),
  );
  console.log("");

  for (const status of ["in-progress", "blocked"]) {
    const group = validItems.filter((item) => item.data.status === status).sort(compareItems);
    if (group.length === 0) continue;
    console.log(`${STATUS_LABEL[status]}`);
    for (const item of group) {
      const checklist = progress(item.body);
      const last = activity.get(item.data.id)?.[0];
      const date = last?.date?.slice(0, 10) ?? item.data.updated;
      const stale = daysSince(date);
      const progressText = checklist.total > 0 ? ` · ${checklist.done}/${checklist.total}` : "";
      const activityText = last
        ? ` · 最近提交 ${last.hash.slice(0, 7)} (${last.date.slice(0, 10)})`
        : " · 无 Roadmap-Item 提交";
      const staleText = stale === null ? "" : ` · 停滞 ${stale} 天`;
      console.log(`- ${item.data.id} ${item.data.title}${progressText}${activityText}${staleText}`);
      const next = section(item.body, "下一步");
      if (next) console.log(`  下一步: ${next.split(/\r?\n/)[0]}`);
      if (status === "blocked") {
        const blocker = section(item.body, "风险 / 阻塞");
        if (blocker) console.log(`  阻塞: ${blocker.split(/\r?\n/)[0]}`);
      }
    }
    console.log("");
  }

  for (const status of ["planned", "idea"]) {
    const group = validItems.filter((item) => item.data.status === status).sort(compareItems);
    if (group.length === 0) continue;
    console.log(`${STATUS_LABEL[status]}`);
    for (const item of group) {
      const milestone = item.data.milestone ? ` · ${item.data.milestone}` : "";
      const parent = item.data.parent ? ` · 上级 ${item.data.parent}` : "";
      console.log(`- ${item.data.id} ${item.data.title}${milestone}${parent}`);
    }
    console.log("");
  }

  const doneCount = validItems.filter((item) => item.data.status === "done").length;
  const droppedCount = validItems.filter((item) => item.data.status === "dropped").length;
  if (doneCount || droppedCount) {
    console.log(`已完成 ${doneCount} · 已放弃 ${droppedCount}`);
    console.log("");
  }

  const unmapped = unmappedProposedNotes(items);
  console.log(`未映射的 proposed Note (${unmapped.length})`);
  if (unmapped.length === 0) console.log("无。");
  else for (const note of unmapped) console.log(`- ${note}`);
  console.log("");

  printErrorsAndWarnings(errors, warnings);
  if (errors.length) process.exitCode = 1;
}

function checkGeneratedFile(items) {
  const expected = buildRoadmap(items).replaceAll("\r\n", "\n");
  if (!existsSync(ROADMAP_FILE)) {
    return ["docs/roadmap/ROADMAP.md 不存在，运行 pnpm roadmap:render"];
  }
  const actual = readFileSync(ROADMAP_FILE, "utf8").replaceAll("\r\n", "\n");
  return actual === expected
    ? []
    : ["docs/roadmap/ROADMAP.md 与条目不一致，运行 pnpm roadmap:render"];
}

function slugify(value) {
  return String(value)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function createItem(args) {
  const slugIndex = args.indexOf("--slug");
  const explicitSlug = slugIndex >= 0 ? args[slugIndex + 1] : null;
  const titleParts = args.filter((arg, index) => {
    if (arg === "--slug") return false;
    if (slugIndex >= 0 && index === slugIndex + 1) return false;
    return !arg.startsWith("--");
  });
  const title = titleParts.join(" ").trim();
  if (!title) {
    console.error('用法: pnpm roadmap:new "<标题>" [--slug <ascii-slug>]');
    process.exitCode = 1;
    return;
  }

  const items = loadItems();
  const max = items.reduce((value, item) => {
    const match = String(item.data.id ?? "").match(/^RM-(\d{4})$/);
    return match ? Math.max(value, Number(match[1])) : value;
  }, 0);
  if (max >= 9999) {
    console.error("RM 编号已用尽（9999）");
    process.exitCode = 1;
    return;
  }

  const id = `RM-${String(max + 1).padStart(4, "0")}`;
  const slug = slugify(explicitSlug ?? title) || "item";
  const filename = `${id}-${slug}.md`;
  const fullPath = path.join(ITEMS_DIR, filename);
  if (existsSync(fullPath)) {
    console.error(`目标文件已存在: docs/roadmap/items/${filename}`);
    process.exitCode = 1;
    return;
  }

  mkdirSync(ITEMS_DIR, { recursive: true });
  const content = `---
id: ${id}
title: ${JSON.stringify(title)}
status: idea
parent: null
depends: []
milestone:
ref: null
updated: ${today()}
shipped: []
external: null
---

## 目标

待补充。

## 进展

- [ ] 待拆解

## 下一步

待补充。

## 验收

待补充。

## 风险 / 阻塞

暂无。
`;
  writeFileSync(fullPath, content, "utf8");
  console.log(`✓ 已创建 docs/roadmap/items/${filename}`);
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "new":
      createItem(args);
      break;
    case "report": {
      report(analyze());
      break;
    }
    case "render": {
      const result = analyze();
      if (result.errors.length) {
        printErrorsAndWarnings(result.errors, result.warnings);
        process.exitCode = 1;
        break;
      }
      const content = buildRoadmap(result.items);
      if (args.includes("--check")) {
        const errors = checkGeneratedFile(result.items);
        if (errors.length) {
          for (const error of errors) console.error(`✗ ${error}`);
          process.exitCode = 1;
        } else {
          console.log("✓ ROADMAP.md 已是最新");
        }
      } else {
        writeFileSync(ROADMAP_FILE, content, "utf8");
        console.log("✓ 已生成 docs/roadmap/ROADMAP.md");
      }
      break;
    }
    case "check": {
      const result = analyze();
      const errors = [...result.errors, ...checkGeneratedFile(result.items)];
      printErrorsAndWarnings(errors, result.warnings);
      if (errors.length) process.exitCode = 1;
      else console.log(`✓ 路线图检查通过（${result.items.length} 个条目）`);
      break;
    }
    default:
      console.error("用法: node scripts/roadmap/roadmap.mjs <new|report|render|check>");
      process.exitCode = 1;
  }
}

main();
