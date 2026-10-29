// 把本地站点某一页存成单文件 HTML：样式与 SVG 雪碧图内联、去掉前端脚本，离线双击可开。
// 用法：node scripts/snapshot-page.ts /daily/2026-10-30 output/日报-2026-10-30.html "标题"
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const [route = "/", out = "output/page.html", title] = process.argv.slice(2);
const base = process.env.SNAPSHOT_BASE ?? "http://127.0.0.1:3000";

const page = await fetch(new URL(route, base), { headers: { accept: "text/html" } });
if (!page.ok) throw new Error(`${route} -> HTTP ${page.status}`);
let html = await page.text();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// 样式表内联
const cssHrefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"[^>]*\/?>/g)].map((m) => m[1]!);
for (const href of cssHrefs) {
  const css = await fetch(new URL(href, base)).then((r) => (r.ok ? r.text() : ""));
  // 样式里的相对资源地址转成绝对，避免离线失效（本项目当前无外链图片）
  const absolute = css.replace(/url\((['"]?)\/(?!\/)/g, `url($1${base}/`);
  html = html.replace(new RegExp(`<link[^>]+href="${escape(href)}"[^>]*/?>`), `<style>\n${absolute}\n</style>`);
}

// 外部 SVG 雪碧图（日报大字标题、版头字样）内联成 defs，否则 file:// 下 <use> 指不到文件
const spriteRefs = [...new Set([...html.matchAll(/href="(\/assets\/[^"#]+\.svg)#[^"]+"/g)].map((m) => m[1]!))];
if (spriteRefs.length) {
  const defs: string[] = [];
  for (const href of spriteRefs) {
    const svg = await fetch(new URL(href, base)).then((r) => (r.ok ? r.text() : ""));
    const inner = svg
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/^[\s\S]*?<svg[^>]*>/, "")
      .replace(/<\/svg>\s*$/, "");
    if (inner.trim()) defs.push(inner);
    html = html.replace(new RegExp(`href="${escape(href)}#`, "g"), `href="#`);
  }
  html = html.replace(
    /<body([^>]*)>/,
    `<body$1><svg aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden"><defs>${defs.join("")}</defs></svg>`,
  );
}

// 前端脚本与预加载移除：离线快照不需要水合，留着只会在本地报错；结构化数据离线也没有意义
html = html
  .replace(/<link[^>]+rel="modulepreload"[^>]*\/?>/g, "")
  .replace(/<link[^>]+rel="manifest"[^>]*\/?>/g, "")
  .replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");

if (title) html = html.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`);

const target = resolve(out);
await mkdir(dirname(target), { recursive: true });
await writeFile(target, html, "utf8");
const kb = (Buffer.byteLength(html) / 1024).toFixed(0);
console.log(JSON.stringify({ route, file: target, kb: Number(kb), css: cssHrefs.length, sprites: spriteRefs.length }));
