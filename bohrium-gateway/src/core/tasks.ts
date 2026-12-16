import crypto from 'node:crypto';
import {
  AGENT_BASE,
  PLATFORM_GATEWAY,
  SB_CLOUD,
  WWW_BASE,
  asArray,
  asNumber,
  asObject,
  asString,
  bohriumApi,
  cloudRequest,
  collectNsnAnswer,
  integralPage,
  nsnPut,
  nsnRequest,
  parseJson,
  photonBalance
} from './bohriumApi';
import { jwtIdentity } from './jwt';
import { info, warn } from './log';

export interface TaskAccount {
  token: string;
  nickname?: string;
  uid?: string;
  orgId?: string;
}

function displayName(a: TaskAccount): string {
  return a.nickname || a.uid || '账号';
}

// ---------------------------------------------------------------- 10000 光子

export interface ClientRegisterStatus {
  eligible: boolean;
  received: boolean;
  oldActivityLogin: boolean;
}

export interface ClaimResult {
  ok: boolean;
  already: boolean;
  text: string;
}

async function hasClientRegisterGift(token: string): Promise<boolean> {
  if (!token) return false;
  const pageSize = 200;
  for (let page = 1; page <= 10; page += 1) {
    const data = await integralPage(token, page, pageSize);
    if (!data) return false;
    for (const it of data.items) {
      if (asNumber(it.changeNum) !== 10000) continue;
      const remark = `${asString(it.remark)} ${asString(it.remarkEn)}`;
      if (
        remark.includes('客户端注册') ||
        remark.toLowerCase().includes('new-user welcome') ||
        remark.toLowerCase().includes('client_register')
      ) {
        return true;
      }
    }
    if (data.total <= page * pageSize || data.items.length === 0) return false;
  }
  return false;
}

/** 首次登录官方客户端 10000 光子的资格与领取状态。 */
export async function clientRegisterStatus(a: TaskAccount): Promise<ClientRegisterStatus | null> {
  const token = a.token;
  if (!token) return null;
  const url = `${WWW_BASE}/bohrapi/v1/sigma-search/api/v1/scix/membership/client-activity?channel=scix-desktop`;
  const r = await bohriumApi(url, token);
  const obj = asObject(r.json);
  if (!obj || asNumber(obj.code) !== 0) return null;
  const data = asObject(obj.data);
  if (!data) return null;
  const firstLogin = data.newUserBenefitFirstLogin === true;
  const oldActivity = data.hasOldActivityLogin === true;
  return {
    eligible: firstLogin && !oldActivity,
    received: await hasClientRegisterGift(token),
    oldActivityLogin: oldActivity
  };
}

/** 领取首次登录客户端 10000 光子（接口无论是否已领都回 code 0，需用余额/流水判断）。 */
export async function claimClientRegisterPhoton(a: TaskAccount): Promise<ClaimResult> {
  const token = a.token;
  if (!token) return { ok: false, already: false, text: '登录态为空' };
  const before = await photonBalance(token);
  const url = `${PLATFORM_GATEWAY}/platform-gateway/v1/membership/receive_photon`;
  const r = await bohriumApi(url, token, 'POST', { eventSubject: 'client_register' });
  const obj = asObject(r.json);
  if (!obj) {
    return { ok: false, already: false, text: `领取返回异常：${r.text.slice(0, 120) || `HTTP ${r.status}`}` };
  }
  const code = asNumber(obj.code);
  if (code !== 0) {
    const errObj = asObject(obj.error);
    const msg = asString(errObj?.msg) || asString(obj.message) || `code=${code}`;
    return { ok: false, already: false, text: `领取失败：${msg}` };
  }
  const after = await photonBalance(token);
  const gained = before !== null && after !== null && after > before;
  if (gained || (await hasClientRegisterGift(token))) {
    info(`${displayName(a)} 领取客户端注册 10000 光子成功：${before ?? '?'} → ${after ?? '?'}`);
    return { ok: true, already: false, text: '已领取 10000 光子（客户端注册赠送）' };
  }
  return { ok: false, already: false, text: '接口未到账（可能已领过或账号不符合活动条件）' };
}

// ---------------------------------------------------------------- 每日任务

export const DAILY_PUBLISHER = 'bohrium-user-community';
const READER_TITLE = 'The Materials Project';

export interface DailyTask {
  key: string;
  title: string;
  desc: string;
  reward: number;
  status: number;
}

export interface DailyStatus {
  date: string;
  tasks: DailyTask[];
  done: number;
  rewardTotal: number;
  rewardDone: number;
}

export interface DailyRun {
  date: string;
  doneBefore: number;
  doneAfter: number;
  total: number;
  lines: string[];
}

function stateText(status: number): string {
  if (status === 1) return '已完成';
  if (status === 0) return '已领取';
  if (status === -1) return '待领取';
  return '未知';
}

export async function dailyTaskList(a: TaskAccount): Promise<DailyStatus | null> {
  const token = a.token;
  if (!token) return null;
  const url = `${PLATFORM_GATEWAY}/platform-gateway/v1/daily-task/list`;
  const r = await bohriumApi(url, token, 'POST', { publisher: DAILY_PUBLISHER });
  const obj = asObject(r.json);
  if (!obj || asNumber(obj.code) !== 0) return null;
  const data = asObject(obj.data);
  if (!data) return null;
  const tasks: DailyTask[] = [];
  for (const item of asArray(data.list)) {
    const t = asObject(item);
    if (!t) continue;
    tasks.push({
      key: asString(t.taskKey),
      title: asString(t.titleZh) || asString(t.titleEn),
      desc: asString(t.descriptionZh) || asString(t.descriptionEn),
      reward: asNumber(t.rewardAmount),
      status: asNumber(t.status ?? -1)
    });
  }
  const done = tasks.filter((t) => t.status === 1).length;
  return {
    date: asString(data.taskDate),
    tasks,
    done,
    rewardTotal: tasks.reduce((sum, t) => sum + t.reward, 0),
    rewardDone: tasks.filter((t) => t.status === 1).reduce((sum, t) => sum + t.reward, 0)
  };
}

async function claimDailyTask(a: TaskAccount, taskKey: string): Promise<boolean> {
  const token = a.token;
  if (!token) return false;
  const url = `${PLATFORM_GATEWAY}/platform-gateway/v1/daily-task/claim`;
  const r = await bohriumApi(url, token, 'POST', { publisher: DAILY_PUBLISHER, taskKey });
  const obj = asObject(r.json);
  return Boolean(obj && asNumber(obj.code) === 0);
}

function readerText(): string {
  return '结合 The Materials Project 科学空间阅读示例，说明该项目如何组织计算材料性质并支持候选化合物筛选，同时指出与实验对照时应关注的限制。';
}

function taskText(taskKey: string): string {
  switch (taskKey) {
    case 'bohrium_literature_reading':
      return readerText();
    case 'bohrium_academic_writing':
      return '请为一篇关于 Materials Project 如何利用第一性原理计算加速材料发现的研究论文撰写约 150 字中文摘要，包含研究背景、方法、主要贡献与适用边界。';
    case 'bohrium_science_space_web':
      return '请说明密度泛函理论中交换关联泛函的常见近似，以及选择泛函时应比较的科学依据。';
    case 'bohrium_science_space_app':
      return '请解释材料高通量计算中形成能和凸包距离分别衡量什么，以及二者在稳定性筛选中的关系。';
    case 'bohrium_science_space_client':
      return '请解释 Materials Project 如何结合第一性原理计算与材料数据库帮助研究者筛选候选化合物，并说明计算结果与实验测量之间需要比较的关键因素。';
    default:
      return '';
  }
}

/** 一键完成每日任务：领取 → 发起真实对话 → 上报 query-events → 取消/清理 → 回读确认。 */
export async function runDailyTasks(a: TaskAccount): Promise<DailyRun> {
  const before = await dailyTaskList(a);
  if (!before) return { date: '', doneBefore: 0, doneAfter: 0, total: 0, lines: ['读取每日任务失败'] };
  const doneBefore = before.done;
  if (before.tasks.length === 0) {
    // 2026-12-16 起官方每日任务列表为空，活动已下线；不再当失败
    return {
      date: before.date,
      doneBefore: 0,
      doneAfter: 0,
      total: 0,
      lines: ['每日任务：官方当前未开放（列表为空）']
    };
  }
  if (before.tasks.length > 0 && doneBefore >= before.tasks.length) {
    return {
      date: before.date,
      doneBefore,
      doneAfter: doneBefore,
      total: before.tasks.length,
      lines: ['今日每日任务已全部完成']
    };
  }
  const lines: string[] = [];
  for (const t of before.tasks) {
    if (t.status === 1) continue;
    if (t.status === -1) {
      if (!(await claimDailyTask(a, t.key))) {
        lines.push(`✗ ${t.title}：领取失败`);
        continue;
      }
      const fresh = await dailyTaskList(a);
      const cur = fresh?.tasks.find((x) => x.key === t.key) ?? t;
      if (cur.status === 1) {
        lines.push(`✓ ${t.title}：已完成`);
        continue;
      }
      if (cur.status !== 0) {
        lines.push(`✗ ${t.title}：领取后状态异常（${cur.status}）`);
        continue;
      }
    }
    const err = await runOneDailyTask(a, t.key);
    lines.push(err === null ? `✓ ${t.title}：已提交` : `✗ ${t.title}：${err}`);
  }
  const after = await dailyTaskList(a);
  const finalLines: string[] = [];
  if (after) {
    for (const t of after.tasks) {
      if (t.status === 1) {
        finalLines.push(`✓ ${t.title}：已完成（+${t.reward} 光子）`);
      } else {
        const line = lines.find((l) => l.includes(t.title));
        finalLines.push(line ?? `· ${t.title}：${stateText(t.status)}`);
      }
    }
    const gained = after.rewardDone - before.rewardDone;
    if (gained > 0) {
      finalLines.push(`今日已到账 +${gained} 光子（完成 ${after.done}/${after.tasks.length} 项）`);
    }
    info(`${displayName(a)} 每日任务 ${doneBefore} → ${after.done}/${before.tasks.length}`);
    return {
      date: after.date || before.date,
      doneBefore,
      doneAfter: after.done,
      total: after.tasks.length || before.tasks.length,
      lines: finalLines
    };
  }
  return {
    date: before.date,
    doneBefore,
    doneAfter: doneBefore,
    total: before.tasks.length,
    lines: lines.length ? lines : ['读取每日任务结果失败']
  };
}

async function runOneDailyTask(a: TaskAccount, taskKey: string): Promise<string | null> {
  const sessionId = crypto.randomUUID();
  try {
    let readerEntryId = '';
    if (taskKey === 'bohrium_literature_reading') {
      const entry = await openReaderExample(a);
      if (!entry) return 'Reader 示例不可用';
      readerEntryId = entry;
    }
    const text = taskText(taskKey);
    if (!text) return `未知任务 ${taskKey}`;
    const sub = await submitCloudChat(a, taskKey, text, sessionId, readerEntryId);
    if (!sub) return '对话提交失败';
    if (!sub.queryId) return '响应未返回查询标识';
    const ev = await reportQueryEvent(a, sub.queryId, taskKey);
    if (!ev.ok) return `事件上报失败${ev.detail ? `（${ev.detail}）` : ''}`;
    if (sub.workflowId) await cancelWorkflow(a, sub.workflowId);
    await removeSession(a, sessionId);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  } finally {
    await removeSession(a, sessionId).catch(() => undefined);
  }
}

async function submitCloudChat(
  a: TaskAccount,
  taskKey: string,
  text: string,
  sessionId: string,
  readerEntryId: string
): Promise<{ workflowId: string; queryId: string } | null> {
  const token = a.token;
  const isWeb = taskKey === 'bohrium_science_space_web';
  const path = isWeb ? '/api/v1/chat?historyCapabilities=sessionForkHistoryV1' : '/api/v1/chat';
  const body: Record<string, unknown> = {
    agentId: 'default',
    sessionId,
    text
  };
  if (readerEntryId) body.readerEntryId = readerEntryId;
  if (taskKey === 'bohrium_science_space_app') body.distributionAppId = 'app';
  const res = await cloudRequest('POST', `${SB_CLOUD}${path}`, token, body, {
    'Idempotency-Key': crypto.randomUUID()
  });
  if (!res || res.status < 200 || res.status >= 300) return null;
  const obj = asObject(res.json);
  if (!obj) return null;
  if (asString(obj.error)) return null;
  const workflowId = asString(obj.workflowId);
  const queryId = ['queryId', 'guidanceId', 'queueItemId', 'workflowId']
    .map((key) => asString(obj[key]))
    .find((v) => v.length > 0) ?? '';
  if (!queryId) return null;
  return { workflowId, queryId };
}

async function reportQueryEvent(
  a: TaskAccount,
  queryId: string,
  taskKey: string
): Promise<{ ok: boolean; detail: string }> {
  const identity = jwtIdentity(a.token);
  const uid = asNumber(identity?.userId);
  const org = asNumber(identity?.orgId);
  if (uid <= 0 || org <= 0) return { ok: false, detail: '读不到 userId/orgId' };
  const body: Record<string, unknown> = {
    userId: uid,
    orgId: org,
    queryId,
    queryTime: Math.floor(Date.now() / 1000),
    eventKey: `${uid}:${org}:${queryId}`,
    task_key: taskKey
  };
  if (taskKey !== 'bohrium_science_space_web' && taskKey !== 'bohrium_science_space_app') {
    body.distributionAppId = 'pc';
  }
  const res = await cloudRequest('POST', `${SB_CLOUD}/api/v1/query-events`, a.token, body);
  if (!res) return { ok: false, detail: '请求失败' };
  const statusOk = res.status >= 200 && res.status < 300;
  const json = asObject(res.json);
  if (!statusOk) return { ok: false, detail: `HTTP ${res.status}` };
  if (json && json.ok === false) return { ok: false, detail: `HTTP ${res.status}` };
  return { ok: true, detail: '' };
}

async function cancelWorkflow(a: TaskAccount, workflowId: string): Promise<boolean> {
  const res = await cloudRequest(
    'POST',
    `${SB_CLOUD}/api/v1/chat/${encodeURIComponent(workflowId)}/cancel`,
    a.token,
    { source: 'api_request' }
  );
  return Boolean(res && res.status >= 200 && res.status < 300);
}

async function removeSession(a: TaskAccount, sessionId: string): Promise<boolean> {
  const body = { sessionIds: [sessionId] };
  const r1 = await cloudRequest('DELETE', `${SB_CLOUD}/api/v1/sessions`, a.token, body);
  const r2 = await cloudRequest('DELETE', `${AGENT_BASE}/api/v1/sessions`, a.token, body);
  return Boolean(r1 && r1.status >= 200 && r1.status < 300 && r2 && r2.status >= 200 && r2.status < 300);
}

async function openReaderExample(a: TaskAccount): Promise<string | null> {
  const token = a.token;
  const base = `${SB_CLOUD}/api/v1/scix/reader`;
  const exRes = await cloudRequest('GET', `${base}/examples`, token);
  const exObj = exRes ? asObject(exRes.json) : null;
  if (!exObj || asNumber(exObj.code) !== 0) return null;
  const ex = asArray(asObject(exObj.data)?.items);
  let caseId = '';
  for (const item of ex) {
    const it = asObject(item);
    if (it && asString(it.title) === READER_TITLE) {
      caseId = asString(it.caseId);
      break;
    }
  }
  if (!caseId) return null;
  const openRes = await cloudRequest('POST', `${base}/examples/${encodeURIComponent(caseId)}/open`, token, {});
  const openedObj = openRes ? asObject(openRes.json) : null;
  if (!openedObj || asNumber(openedObj.code) !== 0) return null;
  const opened = asObject(openedObj.data);
  const entryId = asString(opened?.entryId);
  if (!entryId) return null;
  const entriesRes = await cloudRequest(
    'GET',
    `${base}/entries?entryId=${encodeURIComponent(entryId)}`,
    token
  );
  const entriesObj = entriesRes ? asObject(entriesRes.json) : null;
  if (!entriesObj || asNumber(entriesObj.code) !== 0) return null;
  const entries = asArray(asObject(entriesObj.data)?.items);
  const entryOk = entries.some((item) => {
    const it = asObject(item);
    return Boolean(
      it &&
        asString(it.id) === entryId &&
        asString(asObject(it.source)?.kind) === 'knowledge_base'
    );
  });
  if (!entryOk) return null;
  const docRes = await cloudRequest(
    'GET',
    `${base}/entries/${encodeURIComponent(entryId)}/document?status=1`,
    token
  );
  const docObj = docRes ? asObject(docRes.json) : null;
  if (!docObj || asNumber(docObj.code) !== 0) return null;
  const doc = asObject(docObj.data);
  if (asString(doc?.kind) !== 'ready') return null;
  return entryId;
}

// ---------------------------------------------------------------- 新手任务

export const NOVICE_SCENE = 'novice_task_membership';
const NOVICE_TITLES: Record<string, string> = {
  ai_tutor_asking: 'AI 小导师问答',
  gpt_pro_asking_v2: '专业版问答',
  follow_up_guide: '去追问',
  save_to_note: '保存到笔记',
  open_paper_detail: '打开文献详情',
  collect_paper: '收藏一篇论文',
  share_conversation: '分享对话'
};

export interface NoviceTask {
  key: string;
  name: string;
  desc: string;
  reward: number;
  status: number;
}

export interface NoviceStage {
  stageId: number;
  done: number;
  total: number;
  completed: boolean;
  received: boolean;
  rewardText: string;
}

export interface NoviceList {
  tasks: NoviceTask[];
  allDone: boolean;
  taskDays: number;
  isShow: boolean;
  stages: NoviceStage[];
  done: number;
}

export interface NoviceRun {
  doneBefore: number;
  doneAfter: number;
  total: number;
  skipped?: boolean;
  lines: string[];
}

export async function noviceList(a: TaskAccount): Promise<NoviceList | null> {
  const token = a.token;
  if (!token) return null;
  const url = `${WWW_BASE}/platform-gateway/v1/novice_task/list?scene=${NOVICE_SCENE}`;
  const r = await bohriumApi(url, token);
  const obj = asObject(r.json);
  if (!obj || asNumber(obj.code) !== 0) return null;
  const data = asObject(obj.data);
  if (!data) return null;
  const tasks: NoviceTask[] = [];
  for (const item of asArray(data.tasks)) {
    const t = asObject(item);
    if (!t) continue;
    const key = asString(t.taskKey);
    tasks.push({
      key,
      name:
        asString(t.taskNameZh) ||
        asString(t.taskNameEn) ||
        NOVICE_TITLES[key] ||
        key,
      desc: asString(t.descZh) || asString(t.descEn),
      reward: asNumber(t.rewardPhoton),
      status: asNumber(t.taskStatus ?? 0)
    });
  }
  const stages: NoviceStage[] = [];
  for (const item of asArray(data.stageStatus)) {
    const s = asObject(item);
    if (!s) continue;
    stages.push({
      stageId: asNumber(s.stageId),
      done: asNumber(s.done),
      total: asNumber(s.total),
      completed: s.completed === true,
      received: s.received === true,
      rewardText: asString(s.rewardDescZh) || asString(s.rewardDescEn)
    });
  }
  return {
    tasks,
    allDone: data.isAllTaskDone === true,
    taskDays: asNumber(data.taskDays) || 7,
    isShow: data.isShowNoviceTask !== false,
    stages,
    done: tasks.filter((t) => t.status !== 0).length
  };
}

interface NsnSession {
  sessionId: string;
  agentId: string;
  scene: string;
  model: string;
  firstAnswer: string;
  firstSessionId: string;
  paperId: string;
  publicationId: number;
  paperType: number;
  noteNodeId: string;
  favoriteParentId: string;
}

/** 一键完成新手任务（novice_task_membership 的 7 项）。 */
export async function runNoviceTasks(a: TaskAccount): Promise<NoviceRun> {
  const before = await noviceList(a);
  if (!before) return { doneBefore: 0, doneAfter: 0, total: 0, lines: ['读取新手任务失败'] };
  const doneBefore = before.done;
  if (before.allDone || (before.tasks.length > 0 && doneBefore >= before.tasks.length)) {
    return { doneBefore, doneAfter: doneBefore, total: before.tasks.length, lines: ['新手任务已全部完成'] };
  }
  if (!before.isShow || before.tasks.length === 0) {
    return {
      doneBefore,
      doneAfter: doneBefore,
      total: before.tasks.length,
      skipped: true,
      lines: ['官方暂时关闭了 7 项新手任务活动，等待重新开放']
    };
  }
  const pending = before.tasks.filter((t) => t.status === 0);
  let conv: NsnSession | null = null;
  const ensureConv = async (): Promise<NsnSession | null> => {
    if (conv) return conv;
    conv = await createNsnSession(a, 'pro');
    return conv;
  };
  const lines: string[] = [];
  for (const t of pending) {
    const title = t.name || NOVICE_TITLES[t.key] || t.key;
    let err: string | null = null;
    switch (t.key) {
      case 'ai_tutor_asking': {
        const s = await createNsnSession(a, 'reason');
        if (!s) err = '创建会话失败';
        else if (!conv) conv = s;
        break;
      }
      case 'gpt_pro_asking_v2': {
        const s = await createNsnSession(a, 'pro');
        if (!s) err = '创建会话失败';
        else conv = s;
        break;
      }
      case 'follow_up_guide': {
        const s = await ensureConv();
        err = s
          ? await askNsn(a, s, '沿用上文，形成能与凸包距离在筛选稳定材料时分别提供什么信息？请简要比较。')
          : '创建会话失败';
        break;
      }
      case 'save_to_note': {
        const s = await ensureConv();
        err = s ? await saveNote(a, s) : '创建会话失败';
        break;
      }
      case 'open_paper_detail': {
        const s = await ensureConv();
        err = s ? await openPaper(a, s) : '创建会话失败';
        break;
      }
      case 'collect_paper': {
        const s = await ensureConv();
        err = s ? await collectPaper(a, s) : '创建会话失败';
        break;
      }
      case 'share_conversation': {
        const s = await ensureConv();
        err = s ? await shareSession(a, s.sessionId) : '创建会话失败';
        break;
      }
      default:
        err = '未知任务';
    }
    if (err === null) {
      const confirmed = await awaitNoviceDone(a, t.key);
      lines.push(confirmed ? `✓ ${title}：已完成` : `· ${title}：已提交，等待服务端确认`);
    } else {
      lines.push(`✗ ${title}：${err}`);
    }
  }
  const after = await noviceList(a);
  const doneAfter = after ? after.done : doneBefore;
  const finalLines: string[] = [];
  for (const t of after?.tasks ?? before.tasks) {
    const title = t.name || NOVICE_TITLES[t.key] || t.key;
    finalLines.push(t.status !== 0 ? `✓ ${title}：已完成` : `○ ${title}：待完成`);
  }
  if (doneAfter > doneBefore) {
    finalLines.push(`本次完成 ${doneAfter - doneBefore} 项（${doneBefore} → ${doneAfter}/${before.tasks.length}）`);
  }
  info(`${displayName(a)} 新手任务 ${doneBefore} → ${doneAfter}/${before.tasks.length}`);
  return {
    doneBefore,
    doneAfter,
    total: after?.tasks.length ?? before.tasks.length,
    lines: finalLines
  };
}

async function awaitNoviceDone(a: TaskAccount, key: string): Promise<boolean> {
  for (let i = 0; i < 3; i += 1) {
    const list = await noviceList(a);
    if (list && list.tasks.some((t) => t.key === key && t.status !== 0)) return true;
    await sleep(1500);
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createNsnSession(a: TaskAccount, model: string): Promise<NsnSession | null> {
  const token = a.token;
  const ver = (await snpVersion(a)) || '1.0.0';
  const useNavigator = model === 'reason' && (await grayIn(a, 'adk_science_navigator', ver));
  const agentId = useNavigator ? 'science_navigator' : 'sn';
  const scene = useNavigator ? 'adk_science_navigator' : 'paper';
  const text = '请用两句话解释 Materials Project 怎样利用第一性原理计算帮助筛选稳定材料，并给出一篇相关研究论文。';
  const url = `${AGENT_BASE}/bohrapi/v1/sigma-search/api/v4/ai_search/sessions`;
  const state = nsnState(agentId, scene, model);
  const body = {
    query: text,
    model,
    discipline: 'All',
    scene,
    resource_id_list: [],
    journal_type: 'foreign',
    snp_version: ver,
    SNPReq: nsnOutgoing(text, state)
  };
  const resp = await nsnRequest('POST', url, token, body);
  if (!resp) return null;
  const obj = asObject(parseJson(resp));
  const sid = asString(asObject(obj?.data)?.sessionId);
  if (!sid) return null;
  const s: NsnSession = {
    sessionId: sid,
    agentId,
    scene,
    model,
    firstAnswer: '',
    firstSessionId: sid,
    paperId: '',
    publicationId: 0,
    paperType: 0,
    noteNodeId: '',
    favoriteParentId: ''
  };
  s.firstAnswer = await collectNsnAnswer(token, sid);
  await refreshFromHistory(a, s);
  return s;
}

async function grayIn(a: TaskAccount, scene: string, ver: string): Promise<boolean> {
  const url = `${WWW_BASE}/bohrapi/v1/sigma-search/api/gray/check`;
  const resp = await nsnRequest('POST', url, a.token, { scenes: [scene], snp_version: ver });
  if (!resp) return false;
  const obj = asObject(parseJson(resp));
  const sceneObj = asObject(asObject(obj?.data)?.[scene]);
  return sceneObj?.inGray === true;
}

function nsnState(agentId: string, scene: string, model: string): Record<string, unknown> {
  return {
    agentId,
    scene,
    model,
    biz: {
      sn: {
        model,
        modelOptionKey: `${agentId}:${model}`,
        discipline: 'All',
        journal_type: 'foreign'
      }
    }
  };
}

function nsnOutgoing(text: string, state: Record<string, unknown>): Record<string, unknown> {
  return {
    sessionId: '',
    system: { payload: state },
    channel: {
      schema: 'fe',
      version: 'v1',
      agent: '',
      branchId: '',
      sourceSessionId: '',
      sourceQuestionId: '',
      questionId: '',
      answerId: crypto.randomUUID(),
      messageId: crypto.randomUUID(),
      role: 'user',
      auth: 1,
      uiInfo: {
        localMessageId: crypto.randomUUID(),
        layout: 'main',
        type: 'ui',
        subType: '@bohrium-chat/common/markdown',
        content: { text },
        response: {},
        actionList: [{ key: 'text', action: 'append' }]
      },
      entities: [],
      state: { front_end_state: {} },
      meta: { source: 'web' }
    }
  };
}

async function askNsn(a: TaskAccount, s: NsnSession, text: string): Promise<string | null> {
  const ver = (await snpVersion(a)) || '1.0.0';
  const state = nsnState(s.agentId, s.scene, s.model);
  const snp = { ...nsnOutgoing(text, state), sessionId: s.sessionId };
  const url = `${WWW_BASE}/bohrapi/v1/sigma-search/api/v3/session/chat_agent`;
  const resp = await nsnRequest('POST', url, a.token, { SNPReq: snp, snp_version: ver });
  if (!resp) return '提问请求失败';
  const obj = asObject(parseJson(resp));
  if (!obj) return '提问返回异常';
  if (asNumber(obj.code) !== 0) return `提问失败 code=${asNumber(obj.code)}`;
  await collectNsnAnswer(a.token, s.sessionId);
  await refreshFromHistory(a, s);
  return null;
}

async function refreshFromHistory(a: TaskAccount, s: NsnSession): Promise<void> {
  const url = `${WWW_BASE}/bohrapi/v1/sigma-search/api/v4/${encodeURIComponent(s.sessionId)}/history`;
  const resp = await nsnRequest('GET', url, a.token);
  if (!resp) return;
  const root = asObject(parseJson(resp));
  if (!root) return;
  let paper: Record<string, unknown> | null = null;
  let answer = '';
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = asObject(node);
    if (!obj) return;
    const id = asString(obj.id);
    const pub = asNumber(obj.publicationId);
    if (!paper && pub > 0 && id && /^\d+$/.test(id)) paper = obj;
    const ui = asObject(obj.uiInfo);
    if (
      ui &&
      asString(ui.subType) === '@bohrium-chat/common/markdown' &&
      asString(obj.role) === 'assistant'
    ) {
      const t = asString(asObject(ui.content)?.text);
      if (t.length > answer.length) answer = t;
    }
    for (const key of Object.keys(obj)) walk(obj[key]);
  };
  walk(root);
  if (paper) {
    const p = paper as Record<string, unknown>;
    if (!s.paperId) {
      s.paperId = asString(p.id);
      s.publicationId = asNumber(p.publicationId);
    }
  }
  if (!s.firstAnswer && answer) s.firstAnswer = answer.slice(0, 2000);
}

async function saveNote(a: TaskAccount, s: NsnSession): Promise<string | null> {
  const token = a.token;
  const lib = `${WWW_BASE}/bohrapi/v1/literature-sage`;
  const nbResp = await nsnRequest('POST', `${lib}/api/v1/notebook/list`, token, {
    sortBy: 'updateTime',
    order: 'desc'
  });
  if (!nbResp) return '读取笔记本失败';
  const nbObj = asObject(parseJson(nbResp));
  const list = asObject(nbObj?.data)?.list;
  if (!Array.isArray(list)) return '笔记本列表异常';
  let nbId = '';
  for (const item of list) {
    const it = asObject(item);
    if (it && asNumber(it.notebookType) === 1) {
      nbId = asString(it.notebookNodeId);
      if (nbId) break;
    }
  }
  if (!nbId) return '没有默认笔记本';
  const content = (s.firstAnswer || 'Materials Project 是通过第一性原理计算筛选稳定材料的代表平台。').slice(0, 2000);
  const title = 'Materials Project research';
  const src = {
    title,
    url: `https://www.bohrium.com/chat/${encodeURIComponent(s.firstSessionId || s.sessionId)}`
  };
  const body = {
    platform: 'web',
    scene: 'sn-agent',
    notebookNodeId: nbId,
    content,
    title,
    source: src
  };
  const resp = await nsnRequest('POST', `${lib}/api/v1/notebook/note/create`, token, body);
  if (!resp) return '创建笔记失败';
  const obj = asObject(parseJson(resp));
  if (!obj) return '创建笔记返回异常';
  if (asNumber(obj.code) !== 0) return `创建笔记 code=${asNumber(obj.code)}`;
  s.noteNodeId = asString(asObject(obj.data)?.noteNodeId);
  return null;
}

async function openPaper(a: TaskAccount, s: NsnSession): Promise<string | null> {
  if (!s.paperId || s.publicationId === 0) await refreshFromHistory(a, s);
  if (s.paperId && s.publicationId !== 0) {
    const lib = `${WWW_BASE}/bohrapi/v1/literature-sage`;
    const body = {
      paperList: [{ paperId: s.paperId, publicationId: s.publicationId }]
    };
    const r = await nsnRequest('POST', `${lib}/api/v1/paper/detail`, a.token, body);
    const obj = r ? asObject(parseJson(r)) : null;
    if (!obj || asNumber(obj.code) !== 0) {
      warn(`paper/detail 未成功: ${(r ?? '').slice(0, 120)}`);
    }
  }
  const url = `${WWW_BASE}/platform-gateway/v1/novice_task/done`;
  const resp = await nsnRequest('POST', url, a.token, {
    action: 'open_paper_detail',
    scene: NOVICE_SCENE
  });
  if (!resp) return '任务上报失败';
  const obj = asObject(parseJson(resp));
  if (!obj) return '任务上报返回异常';
  if (asNumber(obj.code) !== 0) return `任务上报 code=${asNumber(obj.code)}`;
  return null;
}

async function collectPaper(a: TaskAccount, s: NsnSession): Promise<string | null> {
  if (!s.paperId || s.publicationId === 0) await refreshFromHistory(a, s);
  if (!s.paperId || s.publicationId === 0) return '回答里没有可用的论文引用';
  const lib = `${WWW_BASE}/bohrapi/v1/literature-sage`;
  const token = a.token;
  const paperType = s.paperType === 1 ? 1 : 0;
  const folders = await nsnRequest('POST', `${lib}/api/v1/favorite/paper/folders`, token, {
    paperId: s.paperId,
    publicationId: s.publicationId,
    paperType
  });
  if (!folders) return '读取收藏目录失败';
  const foObj = asObject(parseJson(folders));
  const fo = asObject(foObj?.data);
  if (!fo) return '收藏目录返回异常';
  const ids = asArray(fo.parentIds).map((x) => asString(x)).filter(Boolean);
  const dirResp = await nsnRequest('GET', `${lib}/api/v1/folder/directory?folderId=0`, token);
  if (!dirResp) return '读取自建目录失败';
  const dirObj = asObject(parseJson(dirResp));
  const dirs = asObject(dirObj?.data)?.result;
  if (!Array.isArray(dirs)) return '自建目录返回异常';
  let rootId = '';
  for (const item of dirs) {
    const d = asObject(item);
    if (!d) continue;
    if (asNumber(d.parentId) === 0 && asNumber(d.privilege) === 1) {
      const fid = asString(d.folderId);
      if (fid && !ids.includes(fid)) {
        rootId = fid;
        break;
      }
    }
  }
  if (!rootId) return '没有可用的自建目录';
  const resp = await nsnRequest('POST', `${lib}/api/v1/favorite/paper/set`, token, {
    paperId: s.paperId,
    publicationId: s.publicationId,
    paperType,
    parentIds: [...ids, rootId]
  });
  if (!resp) return '设置收藏失败';
  const obj = asObject(parseJson(resp));
  if (!obj) return '收藏返回异常';
  if (asNumber(obj.code) !== 0) return `收藏 code=${asNumber(obj.code)}`;
  s.favoriteParentId = rootId;
  return null;
}

async function shareSession(a: TaskAccount, sessionId: string): Promise<string | null> {
  const url = `${WWW_BASE}/bohrapi/v1/sigma-search/api/v3/session/${encodeURIComponent(sessionId)}/share`;
  const resp = await nsnPut(url, a.token, { share: 1 });
  if (!resp) return '分享请求失败';
  const obj = asObject(parseJson(resp));
  if (!obj) return '分享返回异常';
  if (asNumber(obj.code) !== 0) return `分享 code=${asNumber(obj.code)}`;
  return null;
}

async function snpVersion(a: TaskAccount): Promise<string | null> {
  const url = `${WWW_BASE}/bohrapi/v1/sigma-search/api/v1/snp/version`;
  const resp = await nsnRequest('GET', url, a.token);
  if (!resp) return null;
  const obj = asObject(parseJson(resp));
  const version = asString(asObject(obj?.data)?.version);
  return version || null;
}

export { hasClientRegisterGift };
