import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadHandlers } from './load-handlers.mjs';

/** 桩宿主：会话与消息来自 host.chat.*，数据目录走 host.fs。 */
function chatHost(sessions, messages) {
  const store = new Map();
  return {
    store,
    host: {
      'host.chat.listSessions': () => ({ sessions }),
      'host.chat.listMessages': ({ sessionId }) => ({
        sessionId,
        messages: messages[sessionId] || [],
        hasMore: false
      }),
      'host.fs.read': ({ path }) => {
        if (!store.has(path)) throw Object.assign(new Error('not a file'), { code: 'NOT_FOUND' });
        return { content: store.get(path), size: store.get(path).length };
      },
      'host.fs.write': ({ path, content }) => {
        store.set(path, content);
        return null;
      }
    }
  };
}

test('语气素材：从当前工作区的 AiCode 会话里收集用户自己写的成段文字', async () => {
  const long = '我写东西习惯先给结论，再补理由。需要例子的时候，我一般直接贴一段自己写过的文字，不解释例子本身。这一句要够长，才能过三十字的门槛。';
  const { host, store } = chatHost(
    [{ id: 's1', title: '设计稿讨论' }, { id: 's2', title: '杂事' }],
    {
      s1: [
        { id: 'm1', role: 'user', content: long, timestamp: 1000 },
        { id: 'm2', role: 'assistant', content: '好的，我按这个思路来。这是一段很长的回复内容，不应该进入语气素材。', timestamp: 1100 },
        { id: 'm3', role: 'user', content: '帮我改一下', timestamp: 1200 },
        { id: 'm4', role: 'user', content: '失败的一轮内容，不应该被收集进来，因为这一轮报错了。', timestamp: 1300, isError: true },
        { id: 'm5', role: 'user', content: '/ppt 这一条前面带了技能命令，后面的正文照样要收进来，因为它确实是用户自己敲的成段文字。', timestamp: 1400 }
      ],
      s2: [{ id: 'm6', role: 'user', content: '今天先这样。', timestamp: 1500 }]
    }
  );
  const { voiceHandler } = await loadHandlers(host);

  const listed = await voiceHandler({ action: 'sessions' });
  assert.equal(listed.count, 2);

  // 只挑 s1：s2 里那条不该被收进来
  const result = await voiceHandler({ action: 'collect', sessionIds: ['s1'] });
  assert.equal(result.messages, 2, `应只收 2 条成段文字，实际 ${result.messages}：${result.text}`);
  const corpus = store.get('data://voice-corpus.md');
  assert.ok(corpus, '素材要写进数据目录');
  assert.ok(corpus.includes('先给结论'), '应包含用户写的那段');
  assert.ok(!corpus.includes('不应该是错误'), '报错的消息不该收进来');
  assert.ok(!corpus.includes('好的，我按这个思路来'), 'assistant 的消息不该收进来');
  assert.ok(!corpus.includes('/ppt'), '开头的技能命令要去掉');
  assert.ok(corpus.includes('这一条前面带了技能命令'), '命令后面的正文要保留');
});

test('语气档案：没有样本时说清楚，不报错', async () => {
  const { host } = chatHost([{ id: 's1', title: '空会话' }], { s1: [] });
  const { voiceHandler } = await loadHandlers(host);

  const result = await voiceHandler({ action: 'collect' });
  assert.equal(result.messages, 0);
  assert.match(result.text, /还没有 30 字以上的用户消息/);
});

test('语气档案：show 在没建档时返回说明而不是抛错', async () => {
  const { host } = chatHost([], {});
  const { voiceHandler } = await loadHandlers(host);
  const result = await voiceHandler({ action: 'show' });
  assert.match(result.text, /还没有语气档案/);
});

test('语气素材：历史长的会话按时间戳往前翻页，不丢前面的消息', async () => {
  const long = (n) => `第${n}条：这一段是用户自己写的成段文字，用来测试翻页时前面的消息会不会被漏掉，必须够三十字。`;
  // 9 条消息，时间递增；宿主每次只回 3 条，hasMore 表示还有更早的
  const all = Array.from({ length: 9 }, (_, i) => ({
    id: `m${i}`,
    role: 'user',
    content: long(i),
    timestamp: 1000 + i * 10
  }));
  const store = new Map();
  const calls = [];
  const host = {
    'host.chat.listSessions': () => ({ sessions: [{ id: 'long', title: '长会话' }] }),
    'host.chat.listMessages': ({ before }) => {
      calls.push(before ?? null);
      const older = before === undefined ? all : all.filter((m) => m.timestamp < before);
      const batch = older.slice(-3);
      return { messages: batch, hasMore: older.length > 3 };
    },
    'host.fs.read': ({ path }) => {
      if (!store.has(path)) throw Object.assign(new Error('not a file'), { code: 'NOT_FOUND' });
      return { content: store.get(path), size: store.get(path).length };
    },
    'host.fs.write': ({ path, content }) => {
      store.set(path, content);
      return null;
    }
  };
  const { voiceHandler } = await loadHandlers(host);
  const result = await voiceHandler({ action: 'collect' });
  assert.equal(result.messages, 9, `应跨 3 页收齐 9 条，实际 ${result.messages}，请求参数 ${JSON.stringify(calls)}`);
  assert.ok(store.get('data://voice-corpus.md').includes('第0条'), '最早的一条也要收进来');
});

test('语气档案：clear 删掉档案与素材，没建档时不报错', async () => {
  const long = '这一段是用户自己写的成段文字，用来验证清空时素材会不会一起删掉，必须够三十个字才行。';
  const store = new Map();
  const host = {
    'host.chat.listSessions': () => ({ sessions: [{ id: 's1', title: '' }] }),
    'host.chat.listMessages': () => ({ messages: [{ id: 'm', role: 'user', content: long, timestamp: 1 }], hasMore: false }),
    'host.fs.read': ({ path }) => {
      if (!store.has(path)) throw Object.assign(new Error('not a file'), { code: 'NOT_FOUND' });
      return { content: store.get(path), size: store.get(path).length };
    },
    'host.fs.write': ({ path, content }) => {
      store.set(path, content);
      return null;
    },
    'host.fs.delete': ({ path }) => {
      store.delete(path);
      return null;
    }
  };
  const { voiceHandler } = await loadHandlers(host);

  await voiceHandler({ action: 'collect' });
  await voiceHandler({ action: 'save', text: '# 语气档案\n更新：2026-12-03\n' });
  assert.ok(store.has('data://voice.md'));

  const result = await voiceHandler({ action: 'clear' });
  assert.equal(result.profile, true);
  assert.equal(result.corpus, true, '收集的素材也要删掉');
  assert.ok(!store.has('data://voice.md'));
  assert.ok(!store.has('data://voice-corpus.md'));

  const again = await voiceHandler({ action: 'clear' });
  assert.equal(again.profile, false);
  assert.match(again.text, /还没有语气档案/);
});

test('语气素材：只收集用户选中的会话', async () => {
  const long = (tag) => `这是${tag}里用户自己写的一段文字，长度要过三十字门槛，用来确认只收选中的会话。`;
  const store = new Map();
  const host = {
    'host.chat.listSessions': () => ({ sessions: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }] }),
    'host.chat.listMessages': ({ sessionId }) => ({ messages: [{ id: sessionId, role: 'user', content: long(sessionId), timestamp: 1 }], hasMore: false }),
    'host.fs.read': ({ path }) => { if (!store.has(path)) throw Object.assign(new Error('nope'), { code: 'NOT_FOUND' }); return { content: store.get(path), size: 1 }; },
    'host.fs.write': ({ path, content }) => { store.set(path, content); return null; }
  };
  const { voiceHandler } = await loadHandlers(host);
  const result = await voiceHandler({ action: 'collect', sessionIds: ['a', 'c'] });
  assert.equal(result.sessions, 2);
  const corpus = store.get('data://voice-corpus.md');
  assert.ok(corpus.includes('这是a里'));
  assert.ok(corpus.includes('这是c里'));
  assert.ok(!corpus.includes('这是b里'), '没选中的会话不能收');
});
