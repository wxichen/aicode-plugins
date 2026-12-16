import { hostCall } from '@jieapi/plugin-sdk';
import {
  acceptToken,
  createQr,
  ensureAccountApiKey,
  isAccountExpired,
  isAccountUsable,
  parseImportAccounts,
  pollQr,
  publicAccount,
  refreshProfile
} from './accounts';
import type { LoginPollResult } from './accounts';
import { GatewayServer, type GatewayCallEntry } from './gateway';
import { addLog, info, recentLogs, warn } from './log';
import { LoginPortal, type PublicLoginSession } from './loginPortal';
import { ensureProviderAuth, refreshModels as refreshModelCatalog, syncCachedModels } from './models';
import { Store } from './store';
import {
  claimClientRegisterPhoton,
  clientRegisterStatus,
  dailyTaskList,
  noviceList,
  runDailyTasks,
  runNoviceTasks,
  type ClientRegisterStatus,
  type DailyStatus,
  type NoviceList
} from './tasks';
import type { Account, JobState, JobStep, PublicAccount } from './types';

export type TaskAction = 'all' | 'claim' | 'daily' | 'novice';

export interface RefreshAccountResult {
  account: PublicAccount;
  claim: ClientRegisterStatus | null;
  daily: DailyStatus | null;
  novice: NoviceList | null;
  error?: string;
}

export interface AppState {
  server: {
    running: boolean;
    baseUrl: string;
    error: string;
    providerReady: boolean;
    providerError: string;
  };
  models: {
    count: number;
    updatedAt: number;
    syncing: boolean;
    error: string;
  };
  settings: {
    autoDailyEnabled: boolean;
    autoDailyTime: string;
  };
  accounts: PublicAccount[];
  jobs: JobState[];
  batch: {
    running: boolean;
    action: string;
    done: number;
    total: number;
  };
  calls: GatewayCallEntry[];
  logs: ReturnType<typeof recentLogs>;
  notice: {
    inviteClosed: boolean;
    noviceClosed: boolean;
  };
}

const STEP_LABELS: Record<string, string> = {
  claim: '领取 10000 光子',
  daily: '每日任务',
  novice: '新手任务'
};
const MAX_JOB_LINES = 80;
const MAX_JOB_LINE_CHARS = 400;
const MAX_STATE_JOBS = 40;

function appendJobLines(job: JobState, lines: string[]): void {
  for (const line of lines) {
    const text = line.length > MAX_JOB_LINE_CHARS ? `${line.slice(0, MAX_JOB_LINE_CHARS)}…` : line;
    job.lines.push(text);
  }
  if (job.lines.length > MAX_JOB_LINES) {
    job.lines.splice(0, job.lines.length - MAX_JOB_LINES);
  }
}

function stepsFor(action: TaskAction): JobStep[] {
  const keys: string[] =
    action === 'all'
      ? ['claim', 'daily', 'novice']
      : action === 'claim'
        ? ['claim']
        : action === 'daily'
          ? ['daily']
          : ['novice'];
  return keys.map((key) => ({ key, label: STEP_LABELS[key], status: 'pending' }));
}

function stepOf(job: JobState, key: string): JobStep {
  return job.steps.find((s) => s.key === key) as JobStep;
}

function beijingDate(date: Date): string {
  const shifted = new Date(date.getTime() + 8 * 3600_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function beijingMinutes(date: Date): number {
  const shifted = new Date(date.getTime() + 8 * 3600_000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

function summaryOf(job: JobState): string {
  const parts: string[] = [];
  for (const step of job.steps) {
    if (step.status === 'pending') continue;
    const label = step.key === 'claim' ? '10000 光子' : step.label;
    if (step.status === 'ok' || step.status === 'skip') {
      parts.push(`${label}：${step.message || (step.status === 'ok' ? '完成' : '跳过')}`);
    } else if (step.status === 'error') {
      parts.push(`${label}：失败（${step.message || '未知错误'}）`);
    }
  }
  return parts.join(' · ') || '未执行';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class BohriumApp {
  readonly store: Store;
  readonly gateway: GatewayServer;
  private readonly loginPortal: LoginPortal;
  private initPromise: Promise<void> | null = null;
  private gatewayStart: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private schedulerBusy = false;
  private providerReady = false;
  private providerError = '';
  private providerWarned = '';
  private gatewayError = '';
  private modelsSyncing = false;
  private modelError = '';
  private lastModelAttempt = 0;
  private jobs = new Map<string, JobState>();
  private calls: GatewayCallEntry[] = [];
  private batchRunning = false;
  private batchAction = '';
  private batchDone = 0;
  private batchTotal = 0;
  private autoAttempted = new Set<string>();

  constructor(store = new Store()) {
    this.store = store;
    this.loginPortal = new LoginPortal({
      rootUrl: () => this.gateway.rootUrl,
      acceptLoginToken: (token) => this.acceptLoginToken(token),
      log: (message, level = 'info') => addLog(level, message)
    });
    this.gateway = new GatewayServer({
      accounts: () => this.store.getAccounts(),
      models: () => this.store.getSettings().models,
      authToken: () => this.store.getSettings().gatewayToken,
      ensureApiKey: (id) => ensureAccountApiKey(this.store, id),
      log: (message, level = 'info') => addLog(level, message),
      onCall: (entry) => {
        this.calls.push(entry);
        if (this.calls.length > 80) this.calls.shift();
      },
      localRoutes: (req, res, url) => this.loginPortal.handle(req, res, url)
    });
  }

  private async acceptLoginToken(token: string): Promise<{ id: string; nickname: string; uid: string }> {
    const { account } = await acceptToken(this.store, token);
    const pub = publicAccount(account);
    void this.afterAccountChanged(account);
    return { id: pub.id, nickname: pub.nickname, uid: pub.uid };
  }

  async createLoginSession(): Promise<{ sessionId: string; url: string }> {
    await this.ensureInit();
    await this.ensureGateway();
    if (!this.gateway.running) {
      throw new Error(this.gatewayError || '本地网关未运行，无法打开登录页');
    }
    const session = this.loginPortal.createSession();
    return { sessionId: session.id, url: session.url };
  }

  pollLoginSession(sessionId: string): PublicLoginSession {
    return this.loginPortal.poll(sessionId);
  }

  ensureInit(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.initInternal().catch((error) => {
        this.initPromise = null;
        throw error;
      });
    }
    return this.initPromise;
  }

  private async initInternal(): Promise<void> {
    await this.store.init();
    await this.ensureGateway();
    await this.trySyncProvider();
    this.startScheduler();
    const settings = this.store.getSettings();
    const hasKey = this.store.getAccounts().some((a) => Boolean(a.apiKey));
    if (hasKey && (settings.models.length === 0 || Date.now() - settings.modelsAt > 6 * 3600_000)) {
      this.lastModelAttempt = Date.now();
      void this.refreshModels().catch(() => undefined);
    }
  }

  private async ensureGateway(): Promise<void> {
    if (this.gateway.running) return;
    if (this.gatewayStart) return this.gatewayStart;
    this.gatewayStart = this.gateway
      .start()
      .then((port) => {
        this.gatewayError = '';
        info(`本地网关已监听 127.0.0.1:${port}`);
      })
      .catch((error) => {
        this.gatewayError = error instanceof Error ? error.message : String(error);
        warn(`本地网关启动失败：${this.gatewayError}`);
      })
      .finally(() => {
        this.gatewayStart = null;
      });
    return this.gatewayStart;
  }

  private async trySyncProvider(): Promise<void> {
    try {
      await ensureProviderAuth(this.store.getSettings().gatewayToken);
      await syncCachedModels(this.store);
      this.providerReady = true;
      this.providerError = '';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.providerReady = false;
      this.providerError = message;
      if (this.providerWarned !== message) {
        this.providerWarned = message;
        warn(`同步插件提供商配置失败：${message}`);
      }
    }
  }

  private startScheduler(): void {
    if (this.timer) return;
    void this.schedulerTick();
    this.timer = setInterval(() => {
      void this.schedulerTick();
    }, 30_000);
  }

  private async schedulerTick(): Promise<void> {
    if (this.schedulerBusy) return;
    this.schedulerBusy = true;
    try {
      if (!this.gateway.running) await this.ensureGateway();
      if (!this.providerReady) await this.trySyncProvider();
      const settings = this.store.getSettings();
      if (
        this.providerReady &&
        settings.models.length === 0 &&
        !this.modelsSyncing &&
        Date.now() - this.lastModelAttempt > 60_000 &&
        this.store.getAccounts().some((a) => Boolean(a.apiKey))
      ) {
        this.lastModelAttempt = Date.now();
        void this.refreshModels().catch(() => undefined);
      }
      if (!settings.autoDailyEnabled) return;
      const [hourText, minuteText] = settings.autoDailyTime.split(':');
      const targetMinutes = Number(hourText) * 60 + Number(minuteText);
      const now = new Date();
      if (beijingMinutes(now) < targetMinutes) return;
      const today = beijingDate(now);
      for (const key of [...this.autoAttempted]) {
        if (!key.endsWith(`:${today}`)) this.autoAttempted.delete(key);
      }
      const accounts = this.store.getAccounts().filter((a) => isAccountUsable(a));
      for (const account of accounts) {
        const attemptKey = `${account.id}:${today}`;
        if (account.lastAutoDate === today || this.autoAttempted.has(attemptKey)) continue;
        if (this.jobs.get(account.id)?.running) continue;
        // 即使落盘失败，当天也不再每 30 秒重复补跑，避免日志与请求刷屏
        this.autoAttempted.add(attemptKey);
        const job = await this.runAction(account.id, 'all', { source: 'auto', markAutoDate: true });
        await this.notify('Bohrium 自动任务', `${account.nickname || account.uid || '账号'}：${job.summary || ''}`);
      }
    } catch (error) {
      warn(`自动任务调度异常：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.schedulerBusy = false;
    }
  }

  private async notify(title: string, body: string): Promise<void> {
    try {
      await hostCall('host.notify', { title, body: body.slice(0, 900), key: 'bohrium-auto' });
    } catch {
      // 通知失败不影响任务
    }
  }

  async refreshModels(): Promise<{ count: number; added: number; removed: number; total: number }> {
    if (this.modelsSyncing) throw new Error('模型目录正在同步中');
    this.modelsSyncing = true;
    this.lastModelAttempt = Date.now();
    try {
      await ensureProviderAuth(this.store.getSettings().gatewayToken);
      const result = await refreshModelCatalog(this.store);
      this.modelError = '';
      this.providerReady = true;
      this.providerError = '';
      return {
        count: result.count,
        added: result.sync.added,
        removed: result.sync.removed,
        total: result.sync.total
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.modelError = message;
      warn(`模型目录同步失败：${message}`);
      throw error;
    } finally {
      this.modelsSyncing = false;
    }
  }

  async syncProvider(): Promise<{ providerReady: boolean; providerError: string }> {
    await this.ensureGateway();
    await this.trySyncProvider();
    return { providerReady: this.providerReady, providerError: this.providerError };
  }

  private async afterAccountChanged(account: Account): Promise<void> {
    if (!this.providerReady) await this.trySyncProvider();
    const settings = this.store.getSettings();
    if (settings.models.length === 0 && account.apiKey) {
      void this.refreshModels().catch(() => undefined);
    }
    void this.runAction(account.id, 'all', { source: 'login', markAutoDate: true });
  }

  async importAccounts(text: string): Promise<{ imported: PublicAccount[]; errors: string[] }> {
    const items = parseImportAccounts(text);
    if (items.length === 0) {
      return { imported: [], errors: ['没有识别到有效的 Bohrium Token 或导出 JSON'] };
    }
    const imported: PublicAccount[] = [];
    const errors: string[] = [];
    for (const item of items) {
      try {
        const { account } = await acceptToken(this.store, item.token, item);
        imported.push(publicAccount(account));
        void this.afterAccountChanged(account);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    return { imported, errors };
  }

  async createLoginQr(): Promise<{ sceneId: string; qrCode: string } | null> {
    return createQr();
  }

  async pollLoginQr(sceneId: string): Promise<LoginPollResult> {
    const result = await pollQr(this.store, sceneId);
    if (result.status === 'logged_in' && result.account) {
      const account = this.store.getAccount(result.account.id);
      if (account) void this.afterAccountChanged(account);
    }
    return result;
  }

  async deleteAccount(accountId: string): Promise<void> {
    const account = this.store.getAccount(accountId);
    if (!account) return;
    await this.store.removeAccount(accountId);
    this.jobs.delete(accountId);
    info(`已删除账号 ${account.nickname || account.uid || account.id}`);
  }

  async setAccountDisabled(accountId: string, disabled: boolean): Promise<PublicAccount | null> {
    const updated = await this.store.mutateAccount(accountId, (a) => ({ ...a, disabled }));
    return updated ? publicAccount(updated) : null;
  }

  async saveAutoSettings(enabled: boolean, time: string): Promise<void> {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('时间格式应为 HH:mm');
    await this.store.saveSettings({ autoDailyEnabled: enabled, autoDailyTime: time });
  }

  async refreshAccount(accountId: string): Promise<RefreshAccountResult> {
    const account = this.store.getAccount(accountId);
    if (!account) throw new Error('账号不存在');
    if (isAccountExpired(account)) {
      const updated = await this.store.mutateAccount(accountId, (a) => ({
        ...a,
        lastError: '登录态已过期，请重新登录'
      }));
      return {
        account: publicAccount(updated ?? account),
        claim: null,
        daily: null,
        novice: null,
        error: '登录态已过期，请重新登录'
      };
    }
    if (!account.apiKey) {
      await ensureAccountApiKey(this.store, accountId).catch(() => '');
    }
    const refreshed = this.store.getAccount(accountId) ?? account;
    const profile = await refreshProfile(this.store, accountId).catch(() => refreshed);
    const current = profile ?? refreshed;
    const [claim, daily, novice] = await Promise.all([
      clientRegisterStatus(current),
      dailyTaskList(current),
      noviceList(current)
    ]);
    let claimState = current.claimState;
    let claimNote = current.claimNote;
    if (claim) {
      if (claim.received) {
        claimState = 'received';
        claimNote = '已领取客户端注册 10000 光子';
      } else if (claim.eligible) {
        claimState = 'eligible';
        claimNote = '可领取官方客户端首次登录 10000 光子';
      } else {
        claimState = 'ineligible';
        claimNote = claim.oldActivityLogin
          ? '已参加老活动，不符合客户端首次登录资格'
          : '服务端未判定为客户端首次登录（需使用官方客户端渠道登录）';
      }
    }
    const updated = await this.store.mutateAccount(accountId, (a) => ({
      ...a,
      photon: profile?.photon ?? a.photon,
      claimState,
      claimNote,
      dailyDate: daily ? daily.date : a.dailyDate,
      dailyDone: daily ? daily.done : a.dailyDone,
      dailyTotal: daily ? daily.tasks.length : a.dailyTotal,
      noviceOpen: novice ? novice.isShow && novice.tasks.length > 0 : a.noviceOpen,
      noviceDone: novice ? novice.done : a.noviceDone,
      noviceTotal: novice ? novice.tasks.length : a.noviceTotal,
      lastStatusAt: Date.now(),
      lastError: undefined
    }));
    return {
      account: publicAccount(updated ?? current),
      claim,
      daily,
      novice
    };
  }

  async runAllAccounts(
    action: TaskAction,
    source = 'manual-batch'
  ): Promise<{ started: boolean; count: number }> {
    if (this.batchRunning) throw new Error('批量任务正在执行中');
    const targets = this.store
      .getAccounts()
      .filter((a) => isAccountUsable(a) && !this.jobs.get(a.id)?.running);
    if (targets.length === 0) throw new Error('没有可执行的账号（请检查登录状态或是否正在执行）');
    this.batchRunning = true;
    this.batchAction = action;
    this.batchDone = 0;
    this.batchTotal = targets.length;
    info(`批量任务开始：${action} · ${targets.length} 个账号`);
    void (async () => {
      try {
        for (const account of targets) {
          try {
            await this.runAction(account.id, action, { source });
          } catch (error) {
            warn(`批量任务 ${account.nickname || account.uid || account.id} 异常：${error instanceof Error ? error.message : String(error)}`);
          }
          this.batchDone += 1;
        }
      } finally {
        this.batchRunning = false;
        info(`批量任务结束：${action} · ${this.batchDone}/${this.batchTotal}`);
      }
    })();
    return { started: true, count: targets.length };
  }

  async runAction(
    accountId: string,
    action: TaskAction,
    opts: { source?: string; markAutoDate?: boolean } = {}
  ): Promise<JobState> {
    const existing = this.jobs.get(accountId);
    if (existing?.running) return existing;
    const account = this.store.getAccount(accountId);
    if (!account) throw new Error('账号不存在');
    const job: JobState = {
      accountId,
      action,
      running: true,
      startedAt: Date.now(),
      steps: stepsFor(action),
      lines: []
    };
    this.jobs.set(accountId, job);
    try {
      await this.executeJob(account, action, job);
    } catch (error) {
      job.error = error instanceof Error ? error.message : String(error);
      appendJobLines(job, [`✗ 执行异常：${job.error}`]);
      warn(`任务执行异常：${job.error}`);
    } finally {
      job.running = false;
      job.finishedAt = Date.now();
      job.summary = job.summary || summaryOf(job);
      const today = beijingDate(new Date());
      await this.store
        .mutateAccount(accountId, (a) => ({
          ...a,
          lastTaskAt: job.finishedAt,
          lastTaskSummary: job.summary,
          lastTaskLines: job.lines.slice(-40),
          ...(opts.markAutoDate ? { lastAutoDate: today } : {})
        }))
        .catch(() => undefined);
    }
    return job;
  }

  private async executeJob(account: Account, action: TaskAction, job: JobState): Promise<void> {
    if (isAccountExpired(account)) throw new Error('登录态已过期，请重新登录');
    let current = account;
    if (action === 'all' || action === 'claim') {
      const fresh = await refreshProfile(this.store, account.id).catch(() => account);
      if (fresh) current = fresh;
    }
    if (action === 'all' || action === 'claim') await this.stepClaim(current, job);
    if (action === 'all' || action === 'daily') await this.stepDaily(current, job);
    if (action === 'all' || action === 'novice') await this.stepNovice(current, job);
    job.summary = summaryOf(job);
  }

  private async stepClaim(account: Account, job: JobState): Promise<void> {
    const step = stepOf(job, 'claim');
    step.status = 'running';
    const status = await clientRegisterStatus(account);
    if (!status) {
      step.status = 'error';
      step.message = '读取资格失败';
      appendJobLines(job, ['✗ 10000 光子：读取资格失败']);
      return;
    }
    if (status.received) {
      step.status = 'skip';
      step.message = '已领取过';
      appendJobLines(job, ['· 10000 光子：已领取过（客户端注册赠送）']);
      await this.store.mutateAccount(account.id, (a) => ({
        ...a,
        claimState: 'received',
        claimNote: '已领取客户端注册 10000 光子'
      }));
      return;
    }
    if (status.eligible) {
      const result = await claimClientRegisterPhoton(account);
      if (result.ok) {
        step.status = 'ok';
        step.message = '已领取';
        appendJobLines(job, [`✓ ${result.text}`]);
        await refreshProfile(this.store, account.id).catch(() => undefined);
        await this.store.mutateAccount(account.id, (a) => ({
          ...a,
          claimState: 'received',
          claimNote: result.text
        }));
      } else {
        step.status = 'error';
        step.message = result.text;
        appendJobLines(job, [`✗ ${result.text}`]);
        await this.store.mutateAccount(account.id, (a) => ({
          ...a,
          claimState: 'eligible',
          claimNote: result.text
        }));
      }
      return;
    }
    const note = status.oldActivityLogin
      ? '已参加老活动，不符合客户端首次登录资格'
      : '服务端未判定为客户端首次登录（需使用官方客户端渠道登录）';
    step.status = 'skip';
    step.message = '不符合资格';
    appendJobLines(job, [`· 10000 光子：${note}`]);
    await this.store.mutateAccount(account.id, (a) => ({
      ...a,
      claimState: 'ineligible',
      claimNote: note
    }));
  }

  private async stepDaily(account: Account, job: JobState): Promise<void> {
    const step = stepOf(job, 'daily');
    step.status = 'running';
    const result = await runDailyTasks(account);
    appendJobLines(job, result.lines);
    const failed = result.lines.some((line) => line.startsWith('✗'));
    if (result.total === 0) {
      step.status = 'error';
      step.message = '读取失败';
    } else {
      step.status = failed ? 'error' : 'ok';
      step.message = `${result.doneAfter}/${result.total} 项`;
    }
    await this.store.mutateAccount(account.id, (a) => ({
      ...a,
      dailyDate: result.date || a.dailyDate,
      dailyDone: result.doneAfter,
      dailyTotal: result.total || a.dailyTotal
    }));
  }

  private async stepNovice(account: Account, job: JobState): Promise<void> {
    const step = stepOf(job, 'novice');
    step.status = 'running';
    const result = await runNoviceTasks(account);
    appendJobLines(job, result.lines);
    if (result.skipped) {
      step.status = 'skip';
      step.message = '官方暂时关闭';
      await this.store.mutateAccount(account.id, (a) => ({ ...a, noviceOpen: false }));
      return;
    }
    const failed = result.lines.some((line) => line.startsWith('✗'));
    if (result.total === 0) {
      step.status = 'error';
      step.message = '读取失败';
    } else {
      step.status = failed ? 'error' : 'ok';
      step.message = `${result.doneAfter}/${result.total} 项`;
    }
    await this.store.mutateAccount(account.id, (a) => ({
      ...a,
      noviceOpen: result.total > 0,
      noviceDone: result.doneAfter,
      noviceTotal: result.total || a.noviceTotal
    }));
  }

  state(): AppState {
    const settings = this.store.getSettings();
    return {
      server: {
        running: this.gateway.running,
        baseUrl: this.gateway.baseUrl,
        error: this.gatewayError,
        providerReady: this.providerReady,
        providerError: this.providerError
      },
      models: {
        count: settings.models.length,
        updatedAt: settings.modelsAt,
        syncing: this.modelsSyncing,
        error: this.modelError
      },
      settings: {
        autoDailyEnabled: settings.autoDailyEnabled,
        autoDailyTime: settings.autoDailyTime
      },
      accounts: this.store.getAccounts().map(publicAccount),
      jobs: (() => {
        const sorted = [...this.jobs.values()].sort((a, b) => b.startedAt - a.startedAt);
        const running = sorted.filter((job) => job.running);
        const finished = sorted
          .filter((job) => !job.running)
          .slice(0, Math.max(0, MAX_STATE_JOBS - running.length));
        return [...running, ...finished]
          .sort((a, b) => b.startedAt - a.startedAt)
          .map((job) => ({
            ...job,
            steps: job.steps.map((s) => ({ ...s })),
            lines: [...job.lines]
          }));
      })(),
      batch: {
        running: this.batchRunning,
        action: this.batchAction,
        done: this.batchDone,
        total: this.batchTotal
      },
      calls: this.calls.slice(-30).reverse(),
      logs: recentLogs(120),
      notice: { inviteClosed: true, noviceClosed: true }
    };
  }

  async runToolTasks(
    action: TaskAction,
    accountId?: string
  ): Promise<{ results: Array<{ accountId: string; running: boolean; summary?: string; lines?: string[] }> }> {
    const targets = accountId
      ? [this.store.getAccount(accountId)].filter((a): a is Account => Boolean(a))
      : this.store.getAccounts().filter((a) => isAccountUsable(a));
    if (targets.length === 0) throw new Error('没有可执行的账号');
    const results: Array<{ accountId: string; running: boolean; summary?: string; lines?: string[] }> = [];
    const deadline = Date.now() + 80_000;
    for (const account of targets) {
      if (Date.now() >= deadline) {
        results.push({ accountId: account.id, running: false, summary: '已超过单次工具等待时间，请稍后在插件页面执行' });
        break;
      }
      const jobPromise = this.runAction(account.id, action, { source: 'tool' });
      const remaining = Math.max(1000, deadline - Date.now());
      const finished = await Promise.race([
        jobPromise.then((job) => job),
        sleep(remaining).then(() => null)
      ]);
      if (finished) {
        if (finished.running) {
          results.push({ accountId: account.id, running: true, summary: '任务正在执行，请稍后在插件页面查看' });
          break;
        }
        results.push({
          accountId: account.id,
          running: false,
          summary: finished.summary,
          lines: finished.lines.slice(-20)
        });
      } else {
        results.push({ accountId: account.id, running: true, summary: '任务仍在执行，请稍后在插件页面查看' });
        break;
      }
    }
    return { results };
  }
}

export const app = new BohriumApp();
