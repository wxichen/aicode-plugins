import { type PluginHandler } from '@jieapi/plugin-sdk';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { brandTheme, cardOutputs, exportPage, renderCards, renderEnvironment, renderPage, validate } from '../lib/render';

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少参数 ${key}`);
  return value.trim();
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * 渲染脚本跑在插件进程所在的手机容器里，只认容器内真实路径。
 * SSH 模式下工作区在远端，同一个路径在容器里不存在：这里提前说清楚，
 * 而不是让脚本抛一个没有上下文的 ENOENT。
 */
function assertLocalPath(target: string, key: string, isOutput = false): string {
  const resolved = path.resolve(target);
  if (!path.isAbsolute(target)) throw new Error(`${key} 需要用绝对路径`);
  if (!isOutput && !existsSync(resolved)) {
    throw new Error(
      `${key} 在插件运行的容器里不存在：${resolved}。渲染脚本只能读手机容器里的文件；` +
        'SSH 远程模式下工作区在服务器上，请切到本地模式渲染，或先把文件放到容器内可访问的路径。'
    );
  }
  return resolved;
}

export const renderHandler: PluginHandler = async (args) => {
  const action = requireString(args, 'action');

  if (action === 'status') {
    const env = await renderEnvironment();
    return {
      playwright: env.playwright,
      summary: env.playwright ? '容器里可以出图与导出（Playwright 已就绪）。' : env.hint
    };
  }

  if (action === 'theme') {
    const brand = requireString(args, 'brand');
    if (!/^#[0-9a-f]{3,8}$/i.test(brand)) throw new Error('brand 需要是 #RRGGBB 形式的颜色');
    const family = args.family === 'swiss' ? 'swiss' : 'magazine';
    const result = await brandTheme({ brand, family, id: optionalString(args, 'id') });
    if (result.code !== 0) throw new Error(result.output || '主题生成失败');
    return { css: result.output, family, summary: '把输出的 CSS 贴到 deck 的 <style> 末尾，再把 data-theme 改成 brand。' };
  }

  if (action === 'page') {
    const source = assertLocalPath(requireString(args, 'source'), 'source');
    const annotations = assertLocalPath(requireString(args, 'annotations'), 'annotations');
    const output = assertLocalPath(requireString(args, 'output'), 'output', true);
    const result = await renderPage({
      source,
      annotations,
      output,
      style: args.style === 'swiss' ? 'swiss' : 'magazine',
      theme: optionalString(args, 'theme'),
      brand: optionalString(args, 'brand'),
      embed: args.embed === true
    });
    if (result.code !== 0) throw new Error(result.output || '渲染失败');
    return { ok: true, output, log: result.output, summary: `已生成 ${output}` };
  }

  if (action === 'cards') {
    const source = assertLocalPath(requireString(args, 'source'), 'source');
    const result = await renderCards(source);
    const files = await cardOutputs(source);
    if (result.code !== 0) throw new Error(result.output || '出图失败');
    return { ok: true, dir: source, files, log: result.output, summary: `已出图 ${files.length} 张：${files.join(', ')}` };
  }

  if (action === 'export') {
    const source = assertLocalPath(requireString(args, 'source'), 'source');
    const pdf = optionalString(args, 'pdf');
    const png = optionalString(args, 'png');
    if (!pdf && !png) throw new Error('export 需要 pdf 或 png 之一');
    const result = await exportPage({
      source,
      pdf: pdf ? assertLocalPath(pdf, 'pdf', true) : undefined,
      png: png ? assertLocalPath(png, 'png', true) : undefined,
      width: typeof args.width === 'number' ? args.width : undefined,
      scale: typeof args.scale === 'number' ? args.scale : undefined,
      theme: optionalString(args, 'theme'),
      font: optionalString(args, 'font')
    });
    if (result.code !== 0) throw new Error(result.output || '导出失败');
    return { ok: true, pdf: pdf || null, png: png || null, log: result.output, summary: result.output };
  }

  if (action === 'validate') {
    const kind = args.kind === 'social-card' ? 'social-card' : 'ppt';
    const source = optionalString(args, 'source');
    const results = await validate({
      kind,
      source: source ? assertLocalPath(source, 'source') : undefined,
      check: args.check === 'presenter' || args.check === 'sync' ? args.check : 'deck',
      targetMinutes: typeof args.targetMinutes === 'number' ? args.targetMinutes : undefined
    });
    const failed = results.filter((result) => result.code !== 0);
    return {
      ok: failed.length === 0,
      checks: results,
      summary: failed.length
        ? `校验有问题，见输出（${failed.map((item) => item.script).join(', ')}）`
        : '校验通过（WARN 仍建议看一眼）。'
    };
  }

  throw new Error('action 只能是 status / theme / page / cards / export / validate');
};
