/**
 * 插件入口：只做 handler 注册与模块装配。
 *
 * 具体职责已拆到各模块：
 * - host/store       设置与运行态
 * - host/overlay     浮层窗口与素材分片
 * - host/lifecycle   定时器、睡眠、自动启动
 * - speech/          台词生成、TTS
 * - assetPack        扩充素材下载
 */

import { definePlugin, hostCall, log, type PluginArgs, type PluginHandler } from '@jieapi/plugin-sdk';
import { CATALOG_JSON } from './catalog-data';
import {
  DEFAULT_SETTINGS,
  DEFAULT_ROLE_ID,
  findEntry,
  normalizeCatalog,
  normalizeRolePack,
  resolveSlotRoleId,
  resolveWorkText,
  voiceOutputReady,
  type AnimationEntry,
  type RoleEntry
} from './core';
import { ROLES_JSON } from './roles-data';
import {
  errorMessage,
  getSettings,
  isLoaded,
  load,
  readNumber,
  readString,
  registerLoader,
  state,
  updateSettings
} from './host/store';
import {
  adoptOverlayId,
  activeSurfaces,
  closeOverlay,
  notifyPong,
  currentOverlayId,
  hasAnyOverlay,
  surfaceOfOverlay,
  lastLaunchError,
  pushAsset,
  pushAssetChunk,
  openPet,
  postOverlay,
  publishSettings,
  publishState,
  publishWorkStatus,
  syncOverlayWindows,
  PET_SURFACES,
  type PetSurface
} from './host/overlay';
import {
  applyMood,
  costWorkMood,
  notify,
  restartTimers,
  setSleeping,
  shutdown,
  startAutomatically,
  stopTimers,
  touchActivity
} from './host/lifecycle';
import {
  INTERACTIONS,
  listVoiceOptions,
  listTtsPresets,
  probeTtsEndpoint,
  saveTtsKey,
  sayLine,
  speakLine,
  synthesizeSpeech,
  ttsKeyPresent
} from './speech';
import {
  assetStatus,
  cancelDownload,
  startDownloadInBackground,
  downloadAssetPack,
  installedAssets,
  installedRoles,
  isDownloading,
  loadAssetState,
  removeAsset,
  removeRoleAssets,
  roleCatalog,
  roleInstalled,
  startAllRoleDownloadsInBackground,
  startRoleDownloadInBackground
} from './assetPack';
import { maybeProbeMirrors } from './host/mirrors';

registerLoader(loadAssetState);

/**
 * 素材清单：进程侧只需要名字、分类与是否核心，用来校验播放请求并列出动画。
 * 清单随构建内联，避免运行时去读包内资源（data:// 访问不到插件包）。
 */
let catalog: AnimationEntry[] | null = null;

function animationCatalog(): AnimationEntry[] {
  if (!catalog) catalog = normalizeCatalog(CATALOG_JSON);
  return catalog;
}

/**
 * 角色包（构建期内联）：进程侧用它告诉浮层当前槽位该播哪个角色的素材。
 */
let rolePack: RoleEntry[] | null = null;

function roleList(): RoleEntry[] {
  if (!rolePack) rolePack = normalizeRolePack(ROLES_JSON).roles;
  return rolePack;
}

function roleById(id: string): RoleEntry | null {
  if (id === DEFAULT_ROLE_ID) return null;
  return roleList().find((role) => role.id === id) ?? null;
}

/**
 * 某个槽位对应哪个角色 ID。槽位为空时返回空串；槽位 0 缺省为 default。
 */
function roleIdForSurface(surface: PetSurface): string {
  const index = PET_SURFACES.indexOf(surface);
  if (index < 0) return DEFAULT_ROLE_ID;
  return resolveSlotRoleId(getSettings().roles.slots, index);
}

/**
 * 给一个窗口的角色数据包：角色映射 + 已下载素材名（排序后的 `<roleId>--名`）。
 * `default` 角色的映射用 catalog（空，页面按 catalog 自身的分类取）。
 */
function rolePayload(surface: PetSurface): Record<string, unknown> {
  const roleId = roleIdForSurface(surface);
  if (roleId === DEFAULT_ROLE_ID) {
    return { roleId: '', name: '', size: getSettings().pet.size, persona: '', animations: null, assets: [], downloaded: installedAssets() };
  }
  const role = roleById(roleId);
  if (!role) {
    return { roleId, missing: true, name: roleId, size: getSettings().pet.size, persona: '', animations: null, assets: [], downloaded: installedAssets() };
  }
  const downloaded = installedAssets().filter((name) => name.startsWith(roleId + '--'));
  return {
    roleId: role.id,
    name: role.name,
    size: role.size,
    persona: role.persona,
    animations: role.animations,
    assets: role.assets,
    downloaded,
    installed: roleInstalled(role),
    // 构建期实测的逐段包围盒与锚点，页面用它做尺寸归一（缺它会比默认角色小）。
    animationBoxes: role.animationBoxes ?? {},
    animationMs: role.animationMs ?? {},
    charHeight: role.charHeight ?? 267
  };
}

/** 设置与状态推送后，补推一份各窗口自己的角色数据（并行，不逐个窗口串行等）。 */
async function publishRoles(): Promise<void> {
  await Promise.all(
    activeSurfaces().map((surface) =>
      postOverlay({ type: 'pet.role', role: rolePayload(surface) }, surface).catch(() => {})
    )
  );
}

function settingsPayload() {
  return getSettings();
}

function overlayState() {
  return {
    launchError: lastLaunchError() || null,
    overlayOpen: hasAnyOverlay()
  };
}

/**
 * 按开关与槽位同步浮层：
 * - 开关关闭：全部关掉；
 * - 开启：槽位 0 必须有窗口，1/2 按槽位是否选了角色建/关窗口。
 */
async function applyEnabledState(reveal: boolean): Promise<{ opened: boolean; closed: boolean }> {
  const settings = getSettings();
  if (!settings.pet.enabled) {
    stopTimers();
    await closeOverlay();
    return { opened: false, closed: true };
  }
  restartTimers();
  if (!reveal) {
    await Promise.all([publishSettings(), publishState(state.lastAnimation), publishRoles()]);
    return { opened: false, closed: false };
  }
  const result = await syncOverlayWindows(settings.roles.slots);
  await Promise.all([publishSettings(), publishState(state.lastAnimation), publishRoles()]);
  return { opened: result.opened > 0, closed: result.closed > 0 };
}

async function say(text: string, animation?: string | null): Promise<void> {
  const settings = getSettings();
  await load();
  if (!currentOverlayId()) {
    const opened = await openPet();
    if (!opened.ok) throw new Error(opened.message || opened.code || '桌宠浮层不可用');
  }
  await publishState(animation ?? null);
  void settings;
  void text;
}

async function interact(kind: string): Promise<{ ok: boolean; mood: number; text: string; source: string }> {
  const spec = INTERACTIONS[kind];
  if (!spec) throw new Error(`未知互动：${kind}`);
  await load();
  if (state.sleeping) throw new Error('桌宠正在睡觉，请先叫醒它');
  if (!currentOverlayId()) {
    const opened = await openPet();
    if (!opened.ok) throw new Error(opened.message || opened.code || '桌宠浮层不可用');
  }
  const line = await sayLine(spec.kind, state.mood);
  const mood = applyMood(spec.moodDelta);
  await publishState(spec.animation);
  touchActivity();
  return { ok: true, mood, text: line.text, source: line.source };
}

async function playNamed(animation: string): Promise<void> {
  await load();
  if (state.sleeping) throw new Error('桌宠正在睡觉，请先叫醒它');
  if (!currentOverlayId()) {
    const opened = await openPet();
    if (!opened.ok) throw new Error(opened.message || opened.code || '桌宠浮层不可用');
  }
  const items = animationCatalog();
  const known = items.length === 0 || Boolean(findEntry(items, animation));
  if (!known) throw new Error(`没有叫「${animation}」的动画`);
  await publishState(animation);
}

const handlers: Record<string, PluginHandler> = {
  /* ------------------------------------------------------------ 生命周期 */

  'hooks.boot': async () => {
    await load();
    animationCatalog();
    maybeProbeMirrors();
    const result = await startAutomatically();
    return { ok: true, overlay: currentOverlayId(), error: result.code };
  },

  'hooks.enabled': async () => {
    await load();
    maybeProbeMirrors();
    await startAutomatically();
    return { ok: true };
  },

  /**
   * 替换安装/重装后宿主只派发这一个事件，不会触发 `app.started`。
   *
   * 宿主会按**上一版的尺寸**重建窗口（`reloadPlugin`），而新进程手里
   * 没有 `overlayId`，所以要主动拉起一次：`ensureOverlay` 拿到的就是
   * 那个旧尺寸的窗口，再用 `update` 改回当前设置的尺寸。
   * 不先关掉重建——那会白等一整个 WebView 重新加载。
   */
  'hooks.installed': async () => {
    await load();
    if (!getSettings().pet.enabled) return { ok: true };
    maybeProbeMirrors();
    const result = await startAutomatically();
    return { ok: true, overlay: currentOverlayId(), error: result.code };
  },

  'hooks.disabled': async () => {
    await shutdown();
    return { ok: true };
  },

  'hooks.runStarted': async () => {
    await load();
    state.runActive = true;
    state.toolsActive = 0;
    if (!hasAnyOverlay()) return { ok: true };
    const settings = getSettings();
    if (settings.workStatusEnabled) {
      await publishWorkStatus(resolveWorkText(settings, 'thinking'));
      await publishState('工作状态-思考冒泡');
    }
    return { ok: true };
  },

  'hooks.toolStarted': async (args: PluginArgs) => {
    await load();
    state.runActive = true;
    state.toolsActive += 1;
    costWorkMood(1);
    if (!hasAnyOverlay()) return { ok: true };
    if (!getSettings().workStatusEnabled) return { ok: true };
    const toolName = readString(args, 'toolName');
    await publishWorkStatus(resolveWorkText(getSettings(), 'tool', toolName));
    const animation = state.toolsActive > 1 ? '工作状态-忙碌点按' : '工作状态-清点归档';
    await publishState(animation);
    return { ok: true };
  },

  'hooks.toolFinished': async (args: PluginArgs) => {
    await load();
    state.toolsActive = Math.max(0, state.toolsActive - 1);
    if (!hasAnyOverlay() || !getSettings().workStatusEnabled) return { ok: true };
    if (readString(args, 'status') === 'error') {
      await publishWorkStatus(resolveWorkText(getSettings(), 'toolError'));
      await publishState('工作状态-垂头叹气冒汗');
    }
    return { ok: true };
  },

  'hooks.runFinished': async (args: PluginArgs) => {
    await load();
    state.runActive = false;
    state.toolsActive = 0;
    const status = readString(args, 'status', 'success');
    const succeeded = status === 'success';
    const settings = getSettings();
    if (hasAnyOverlay() && settings.workStatusEnabled) {
      applyMood(succeeded ? 6 : -4);
      // 没配语音时台词无处可去（气泡已移除），不白花一次模型调用。
      const line = voiceOutputReady(settings)
        ? await speakLine(succeeded ? 'success' : 'error', state.mood)
        : null;
      // finished=true 让页面在显示结束文案的同时决定要不要敲一下提示音。
      await publishWorkStatus(resolveWorkText(settings, succeeded ? 'done' : 'failed'), true);
      await publishState(succeeded ? '工作状态-雀跃庆祝' : '工作状态-垂头叹气冒汗');
      if (line) sayAloudSafe(line.text);
    }
    if (succeeded ? settings.notifyOnRunFinished : settings.notifyOnToolError) {
      await notify(
        `${settings.petName} · ${succeeded ? '任务完成' : '任务结束'}`,
        succeeded ? '这一轮已经跑完啦，可以来看看结果。' : `这一轮状态：${status}`
      );
    }
    return { ok: true };
  },

  /* ------------------------------------------------------------ 浮层消息 */

  'overlay.message': async (args: PluginArgs) => {
    await load();
    // 宿主随消息送来窗口 id。进程重启（插件更新）后自己的 overlayId 是空的，
    // 不接住这个值，后续 publishSettings 就全都发不出去。
    const overlayId = readString(args, 'overlayId');
    adoptOverlayId(overlayId);
    const surface: PetSurface = surfaceOfOverlay(overlayId) ?? 'pet';
    const payload =
      args.payload && typeof args.payload === 'object' ? (args.payload as Record<string, unknown>) : {};
    const type = typeof payload.type === 'string' ? payload.type : '';

    switch (type) {
      case 'pet.pong': {
        notifyPong(surface);
        return { ok: true };
      }
      case 'pet.diag': {
        // 页面回报的现场数据：一次日志即可定位尺寸问题的环节。
        log(
          `[diag] ${readString(payload, 'tag')} | size=${readNumber(payload, 'size', -1)}` +
            ` area=${readNumber(payload, 'areaPercent', -1)}` +
            ` target=${readNumber(payload, 'targetW', -1)}x${readNumber(payload, 'targetH', -1)}` +
            ` canvas=${readNumber(payload, 'canvasW', -1)}x${readNumber(payload, 'canvasH', -1)}` +
            ` css=${readNumber(payload, 'cssW', -1)}x${readNumber(payload, 'cssH', -1)}` +
            ` dpr=${readNumber(payload, 'deviceDpr', -1)}` +
            ` loaded=${isLoaded()}`
        );
        return { ok: true };
      }
      case 'pet.ready': {
        // 同 `pet.hello`：配置没读完就推，页面会照默认值重建窗口。
        if (!isLoaded()) return { ok: false, reason: 'not-ready' };
        await publishSettings();
        await postOverlay({ type: 'pet.role', role: rolePayload(surface) }, surface);
        await postOverlay({ type: 'pet.assets', names: installedAssets() }, surface);
        await publishState(state.lastAnimation);
        // 窗口重建后页面是全新的，上一轮的状态文字要补发，否则正在跑的任务会看不到进度。
        if (state.lastWorkStatus) await publishWorkStatus(state.lastWorkStatus);
        return { ok: true };
      }
      case 'pet.hello': {
        // 页面启动后主动请求重推。浮层桥没有 `aicode.invoke`，这是页面
        // 唯一能主动要到设置的方式（旧代码里的 `ui.settings.get` 一直失败）。
        if (!isLoaded()) return { ok: false, reason: 'not-ready' };
        await publishSettings();
        await postOverlay({ type: 'pet.role', role: rolePayload(surface) }, surface);
        await postOverlay({ type: 'pet.assets', names: installedAssets() }, surface);
        await publishState(state.lastAnimation);
        if (state.lastWorkStatus) await publishWorkStatus(state.lastWorkStatus);
        return { ok: true };
      }
      case 'pet.tap': {
        touchActivity();
        applyMood(1);
        if (state.sleeping) {
          await publishState('原地小憩沉眠');
        }
        return { ok: true };
      }
      case 'pet.interact': {
        try {
          return await interact(readString(payload, 'kind', 'headpat'));
        } catch (error) {
          return { ok: false, message: errorMessage(error) };
        }
      }
      case 'pet.toggleSleep': {
        touchActivity();
        return setSleeping(!state.sleeping);
      }
      case 'pet.say': {
        await say(readString(payload, 'text', '嗯？'));
        return { ok: true };
      }
      case 'pet.play': {
        await say('', readString(payload, 'name'));
        return { ok: true };
      }
      case 'pet.hide': {
        await updateSettings({ ...getSettings(), pet: { ...getSettings().pet, enabled: false } });
        stopTimers();
        await closeOverlay();
        return { ok: true };
      }
      case 'pet.saveSize': {
        const size = readNumber(payload, 'size', getSettings().pet.size);
        await updateSettings({ ...getSettings(), pet: { ...getSettings().pet, size } });
        return { ok: true };
      }
      case 'pet.openSettings': {
        await hostCall('host.tip', {
          title: '桌宠设置',
          text: '在「设置 → 插件 → AiCode 桌宠 → 插件配置」里调整外观、动作与语音。'
        }).catch(() => {});
        return { ok: true };
      }
      case 'asset.request': {
        const name = readString(payload, 'name');
        return pushAsset(name, surface);
      }
      case 'asset.chunk': {
        await pushAssetChunk(readString(payload, 'name'), readNumber(payload, 'index', 0), surface);
        return { ok: true };
      }
      case 'asset.download': {
        return downloadAssetPack();
      }
      case 'pet.refresh': {
        await publishSettings();
        await publishRoles();
        await publishState(state.lastAnimation);
        return { ok: true };
      }
      default:
        return { ok: true };
    }
  },

  /* ------------------------------------------------------------ 设置与状态 */

  'ui.settings.get': async () => {
    await load();
    // 带上 ready 标志：页面据此区分「真实配置」与「进程刚启动时的默认值」。
    // 更新后进程可能还没读完配置文件，此时返回的是 DEFAULT_SETTINGS(size=200)，
    // 页面若照此建窗口，尺寸就全错了。
    return { settings: settingsPayload(), ready: isLoaded(), ...overlayState() };
  },

  'ui.settings.save': async (args: PluginArgs) => {
    await load();
    await updateSettings(args.settings);
    const after = getSettings();
    // 每次保存都按当前开关与槽位收敛窗口：只依赖「由关转开」的话，
    // 首次安装（enabled 本来就是 true）永远不会创建窗口。
    // applyEnabledState 内部已推送设置/状态/角色，不再重复推一遍。
    const result = await applyEnabledState(after.pet.enabled);
    return { settings: after, ...overlayState(), ...result };
  },

  /**
   * 工作状态文字的实时预览。
   *
   * 设置页拖滑块时不能每次都落盘（一次拖动会有上百个中间值），
   * 也不能改内存里的设置（那会把未保存的值当成真实配置）。
   * 这里只把临时位置/字号/文案推给浮层，让使用者在悬浮窗里看到落点。
   */
  'ui.workstatus.preview': async (args: PluginArgs) => {
    await load();
    const settings = getSettings();
    if (!hasAnyOverlay()) return { ok: false, reason: 'overlay-closed' };
    await postOverlay({
      type: 'pet.workstatus.preview',
      textPosition: readNumber(args, 'textPosition', settings.workStatus.textPosition),
      textSize: readNumber(args, 'textSize', settings.workStatus.textSize),
      outline: readNumber(args, 'outline', settings.workStatus.outline),
      shadow: readNumber(args, 'shadow', settings.workStatus.shadow),
      sample: readString(args, 'sample')
    });
    return { ok: true };
  },

  /** 结束预览，回到已保存的值。 */
  'ui.workstatus.previewEnd': async () => {
    await load();
    await postOverlay({ type: 'pet.workstatus.previewEnd' });
    return { ok: true };
  },

  'ui.settings.reset': async () => {
    await load();
    await updateSettings(DEFAULT_SETTINGS);
    const result = await applyEnabledState(DEFAULT_SETTINGS.pet.enabled);
    return { settings: getSettings(), ...overlayState(), ...result };
  },

  'ui.pet.state': async () => {
    await load();
    if (!isLoaded()) return { ready: false };
    // 兜底自愈：开关是开的、但主窗口或同伴窗口缺失时顺手补建。
    // 用户打开设置页这一动作本身就是「现在要用桌宠」的明确信号。
    if (getSettings().pet.enabled) {
      await syncOverlayWindows(getSettings().roles.slots).catch(() => null);
    }
    return {
      ready: true,
      settings: getSettings(),
      state,
      assets: installedAssets(),
      rolesInstalled: installedRoles(),
      ...overlayState()
    };
  },

  'ui.pet.open': async () => openPet(),

  'ui.pet.show': async () => {
    await load();
    await updateSettings({ ...getSettings(), pet: { ...getSettings().pet, enabled: true } });
    const result = await applyEnabledState(true);
    return { settings: getSettings(), ...overlayState(), ...result };
  },

  'ui.pet.hide': async () => {
    await load();
    await updateSettings({ ...getSettings(), pet: { ...getSettings().pet, enabled: false } });
    stopTimers();
    await closeOverlay();
    return { settings: getSettings(), overlayOpen: false };
  },

  'ui.pet.say': async () => {
    await load();
    const line = await sayLine('greet', state.mood);
    await say(line.text);
    return { ok: true, text: line.text, source: line.source };
  },

  'ui.pet.play': async (args: PluginArgs) => {
    await playNamed(readString(args, 'animation'));
    return { ok: true };
  },

  'ui.pet.interact': async (args: PluginArgs) => interact(readString(args, 'kind')),

  'ui.pet.animations': async () => {
    await load();
    const items = animationCatalog();
    const installed = new Set(installedAssets());
    return {
      items: items.map((item) => ({
        name: item.name,
        cat: item.cat,
        core: item.core,
        noMirror: item.noMirror,
        bytes: item.bytes,
        available: item.core || installed.has(item.name)
      }))
    };
  },

  /* ------------------------------------------------------------ 角色 */

  /** 16 位角色与安装状态；设置页角色卡片与槽位选择用。 */
  'ui.roles.list': async () => {
    await load();
    const installedMap = installedRoles();
    const installedNow = installedAssets();
    return {
      roles: roleCatalog().map((role) => {
        const prefix = role.id + '--';
        const downloadedCount = installedNow.filter((name) => name.startsWith(prefix)).length;
        return {
          id: role.id,
          name: role.name,
          size: role.size,
          persona: role.persona,
          installed: installedMap[role.id] === true,
          downloadedCount,
          assetCount: role.assets.length,
          assets: role.assets,
          bytes: role.bytes,
          categories: role.animations.categories,
          idle: role.animations.idle,
          turn: role.animations.turn,
          drag: role.animations.drag,
          clicks: role.animations.clicks
        };
      })
    };
  },

  /** 后台下载某个角色的素材；返回 { started }。 */
  'ui.roles.download': async (args: PluginArgs) => {
    await load();
    return startRoleDownloadInBackground(readString(args, 'roleId'));
  },

  /** 一键下载全部未完整下载的角色（入队依次下载）。 */
  'ui.roles.downloadAll': async () => {
    await load();
    return startAllRoleDownloadsInBackground();
  },

  /** 删除某个角色的全部已下素材。 */
  'ui.roles.remove': async (args: PluginArgs) => {
    await load();
    const result = await removeRoleAssets(readString(args, 'roleId'));
    await publishSettings();
    await publishRoles();
    return result;
  },

  'ui.roles.status': async () => {
    await load();
    const status = assetStatus();
    return {
      running: isDownloading(),
      installed: installedRoles(),
      roleId: (status.roleId as string | null) ?? null,
      queue: Array.isArray(status.queue) ? (status.queue as string[]) : []
    };
  },

  /** 下载完成后把新素材同步给各窗口：重新下发角色数据 + 素材列表。 */
  'ui.roles.refresh': async () => {
    await load();
    await publishRoles();
    await postOverlay({ type: 'pet.assets', names: installedAssets() }, 'all');
    return { ok: true };
  },

  'ui.pet.deleteAsset': async (args: PluginArgs) => {
    await load();
    const name = readString(args, 'name');
    return removeAsset(name);
  },

  /* ------------------------------------------------------------ 素材包 */

  'ui.assets.status': async () => {
    await load();
    return assetStatus();
  },

  'ui.assets.downloaded': async () => {
    await load();
    return { names: installedAssets() };
  },

  // 后台启动：设置页的取消按钮要在下载过程中立即可用。
  'ui.assets.download': async () => startDownloadInBackground(),

  'ui.assets.cancel': async () => {
    cancelDownload();
    return { ok: true };
  },

  /* ------------------------------------------------------------ 语音 */

  'ui.voice.options': async () => listVoiceOptions(),

  'ui.tts.presets': async () => listTtsPresets(),

  'ui.tts.state': async () => {
    await load();
    return { tts: getSettings().voice.tts, hasKey: await ttsKeyPresent() };
  },

  'ui.tts.saveKey': async (args: PluginArgs) => {
    await load();
    await saveTtsKey(readString(args, 'apiKey'));
    const hasKey = await ttsKeyPresent();
    const settings = getSettings();
    await updateSettings({
      ...settings,
      voice: { ...settings.voice, tts: { ...settings.voice.tts, hasKey } }
    });
    return { hasKey };
  },

  'ui.tts.probe': async (args: PluginArgs) => {
    await load();
    const current = getSettings().voice.tts;
    const baseUrl = readString(args, 'baseUrl') || current.baseUrl;
    const protocol = readString(args, 'provider', current.provider) === 'gemini' ? 'gemini' : 'openai';
    return probeTtsEndpoint(baseUrl, protocol);
  },

  'ui.tts.preview': async (args: PluginArgs) => {
    await load();
    const text = readString(args, 'text') || '你好呀，我是' + getSettings().petName + '。';
    try {
      const audio = await synthesizeSpeech(getSettings(), text);
      if (!audio) return { ok: false, reason: '语音未配置或缺少工具/密钥' };
      if (!currentOverlayId()) {
        const opened = await openPet();
        if (!opened.ok) return { ok: false, reason: opened.message || opened.code || '浮层不可用' };
      }
      await postOverlay({ type: 'pet.speech', audio });
      return { ok: true, durationHintMs: audio.durationHintMs };
    } catch (error) {
      return { ok: false, reason: errorMessage(error) };
    }
  },

  /* ------------------------------------------------------------ AI 工具 */

  'tools.say': async (args: PluginArgs) => {
    const text = readString(args, 'text');
    if (!text) throw new Error('text 不能为空');
    await say(text.slice(0, 240), readString(args, 'animation') || null);
    return { ok: true, text, pet: getSettings().petName };
  },

  'tools.listAnimations': async (args: PluginArgs) => {
    await load();
    const items = animationCatalog();
    const installed = new Set(installedAssets());
    const category = readString(args, 'category');
    const rows = items
      .filter((item) => !category || item.cat === category)
      .map((item) => ({
        name: item.name,
        category: item.cat,
        available: item.core || installed.has(item.name)
      }));
    return { total: rows.length, animations: rows };
  },

  'tools.play': async (args: PluginArgs) => {
    const animation = readString(args, 'animation');
    if (!animation) throw new Error('animation 不能为空');
    await playNamed(animation);
    return { ok: true, animation };
  },

  'tools.sleep': async (args: PluginArgs) => {
    await load();
    const action = readString(args, 'action', 'toggle');
    return setSleeping(action === 'sleep' ? true : action === 'wake' ? false : !state.sleeping);
  },

  'tools.interact': async (args: PluginArgs) => interact(readString(args, 'kind', 'headpat')),

  'ui.debug.catalog': async () => {
    const items = animationCatalog();
    return { count: items.length, sample: items.slice(0, 5) };
  }
};

/** 朗读失败不能影响主流程，这里吞掉异常只记日志。 */
async function sayAloudSafe(text: string): Promise<void> {
  try {
    const { speakAloud } = await import('./speech');
    await speakAloud(text);
  } catch (error) {
    log('朗读失败：' + errorMessage(error));
  }
}

definePlugin({ handlers });
