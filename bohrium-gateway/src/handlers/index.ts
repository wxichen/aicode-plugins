import type { PluginHandler } from '@jieapi/plugin-sdk';
import { app, type TaskAction } from '../core/app';
import { warn } from '../core/log';

const ACTIONS: TaskAction[] = ['all', 'claim', 'daily', 'novice'];

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseAction(value: unknown): TaskAction {
  const action = text(value) as TaskAction;
  if (!ACTIONS.includes(action)) throw new Error('action 必须是 all / claim / daily / novice');
  return action;
}

export const handlers: Record<string, PluginHandler> = {
  'hooks.init': async () => {
    await app.ensureInit();
    const state = app.state();
    return {
      ok: true,
      server: state.server,
      accounts: state.accounts.length,
      models: state.models.count
    };
  },

  'tools.status': async () => {
    await app.ensureInit();
    const state = app.state();
    return {
      server: state.server,
      models: state.models,
      settings: state.settings,
      accounts: state.accounts,
      jobs: state.jobs,
      recentCalls: state.calls.slice(0, 10),
      notice: {
        inviteClosed: true,
        noviceClosed: true,
        text: 'Bohrium 官方近期调整策略：当前只保留新人赠送额度，每日任务、Windows 客户端 10000 光子、7 项新手任务与邀请活动均已关闭；官方模型网关 API Key 现仅能使用账户余额（已改为网页登录态直调会话模型）。本插件不包含邀请码绑定。'
      }
    };
  },

  'tools.runTasks': async (args) => {
    await app.ensureInit();
    const action = parseAction(args.action);
    const accountId = text(args.accountId) || undefined;
    const result = await app.runToolTasks(action, accountId);
    return { ok: true, action, ...result };
  },

  'page.state': async () => {
    await app.ensureInit();
    return app.state();
  },

  'page.loginQrCreate': async () => {
    await app.ensureInit();
    const qr = await app.createLoginQr();
    if (!qr) throw new Error('获取微信登录二维码失败，请稍后重试');
    return qr;
  },

  'page.loginQrPoll': async (args) => {
    await app.ensureInit();
    const sceneId = text(args.sceneId);
    if (!sceneId) throw new Error('缺少 sceneId');
    return app.pollLoginQr(sceneId);
  },

  'page.phoneLoginStart': async () => {
    await app.ensureInit();
    return app.createLoginSession();
  },

  'page.phoneLoginPoll': async (args) => {
    await app.ensureInit();
    const sessionId = text(args.sessionId);
    if (!sessionId) throw new Error('缺少 sessionId');
    return app.pollLoginSession(sessionId);
  },

  'page.importAccounts': async (args) => {
    await app.ensureInit();
    const input = typeof args.text === 'string' ? args.text : '';
    if (!input.trim()) throw new Error('请粘贴 Token 或旧版导出的账号 JSON');
    return app.importAccounts(input);
  },

  'page.deleteAccount': async (args) => {
    await app.ensureInit();
    const accountId = text(args.accountId);
    if (!accountId) throw new Error('缺少 accountId');
    await app.deleteAccount(accountId);
    return { ok: true };
  },

  'page.toggleAccount': async (args) => {
    await app.ensureInit();
    const accountId = text(args.accountId);
    if (!accountId) throw new Error('缺少 accountId');
    const account = await app.setAccountDisabled(accountId, args.disabled === true);
    if (!account) throw new Error('账号不存在');
    return { ok: true, account };
  },

  'page.refreshAccount': async (args) => {
    await app.ensureInit();
    const accountId = text(args.accountId);
    if (!accountId) throw new Error('缺少 accountId');
    return app.refreshAccount(accountId);
  },

  'page.runAction': async (args) => {
    await app.ensureInit();
    const accountId = text(args.accountId);
    if (!accountId) throw new Error('缺少 accountId');
    const action = parseAction(args.action);
    void app.runAction(accountId, action, { source: 'manual' }).catch((error) => {
      warn(`手动任务启动失败：${error instanceof Error ? error.message : String(error)}`);
    });
    return { ok: true };
  },

  'page.runAll': async (args) => {
    await app.ensureInit();
    const action = parseAction(args.action);
    const result = await app.runAllAccounts(action, 'manual-batch');
    return { ok: true, ...result };
  },

  'page.saveSettings': async (args) => {
    await app.ensureInit();
    const enabled = args.autoDailyEnabled === true;
    const time = text(args.autoDailyTime) || app.state().settings.autoDailyTime;
    await app.saveAutoSettings(enabled, time);
    return { ok: true, settings: app.state().settings };
  },

  'page.syncModels': async () => {
    await app.ensureInit();
    return app.refreshModels();
  },

  'page.syncProvider': async () => {
    await app.ensureInit();
    return app.syncProvider();
  }
};
