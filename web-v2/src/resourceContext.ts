/*
 * code is far away from bugs with Hatsune Miku protecting
 * With Miku's leek and song, bugs fade into silence.
 *
 * Miku Guardian in VSCode
 *               39       39
 *              ┏┓       ┏┓
 *             ┏┛┻━━━━━━━┛┻┓
 *         ♪━━━┫   ◕   ◕   ┣━━━♪
 *             ┃     ▽     ┃
 *             ┃  ネギ ミク ┃
 *             ┗━┓       ┏━┛
 *               ┃       ┗━━━━━┓
 *               ┃  Sing Code  ┣━┓
 *               ┃  Kill BUGs  ┏━┛
 *               ┃  Build OK   ┃
 *               ┗┓┓┏━━━━━━━┳┓┏┛
 *                ┃┫┫       ┃┫┫
 *                ┗┻┛       ┗┻┛
 *
 *         ♪ Miku Miku ni shite ageru ♪
 */
import type { SiteConfig } from "./shared/types";

export interface ResourceContextParts {
  vm?: string;
  service?: string;
  action?: string;
  path?: string;
}

export function siteCategory(config: Pick<SiteConfig, "tag">): string {
  return config.tag.trim() || "未分类";
}

export function resourceContext(
  config: Pick<SiteConfig, "site" | "tag">,
  parts: ResourceContextParts = {},
): string {
  const segments = [
    `分类：${siteCategory(config)}`,
    `站点：${config.site}`,
  ];
  if (parts.vm) segments.push(`VM：${parts.vm}`);
  if (parts.service) segments.push(`服务：${parts.service}`);
  if (parts.action) segments.push(`动作：${parts.action}`);
  if (parts.path) segments.push(`路径：${parts.path}`);
  return segments.join(" / ");
}

export function fixedContext(category: string, ...parts: string[]): string {
  return [`分类：${category}`, ...parts.filter(Boolean)].join(" / ");
}

export function englishFixedContext(category: string, ...parts: string[]): string {
  return [`Category: ${category}`, ...parts.filter(Boolean)].join(" / ");
}

export function englishResourceContext(config: Pick<SiteConfig, "site" | "tag">, parts: ResourceContextParts = {}): string {
  const segments = [`Category: ${config.tag.trim() || "Uncategorized"}`, `Site: ${config.site}`];
  if (parts.vm) segments.push(`VM: ${parts.vm}`);
  if (parts.service) segments.push(`Service: ${parts.service}`);
  if (parts.action) segments.push(`Action: ${parts.action}`);
  if (parts.path) segments.push(`Path: ${parts.path}`);
  return segments.join(" / ");
}
