/** 项目标签：按单条记忆存，改名迁移、删除清理、损坏容错。 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { labelKey, labelOf, readLabels, setLabel, renameLabel, dropLabel, MAX_LABEL_CHARS } from '../src/handlers/labels';

const dir = mkdtempSync(path.join(tmpdir(), 'label-'));
try {
  assert.deepEqual(readLabels(dir), {});

  const k = labelKey('project', 'default-8c14e7ae', 'aicode-new-build.md');
  assert.equal(k, 'project/default-8c14e7ae/aicode-new-build.md');
  assert.equal(labelKey('global', 'ignored', 'g.md'), 'global//g.md', '全局不带目录段');

  // 设置
  const r = setLabel(dir, k, 'aicode-new');
  assert.equal(r.label, 'aicode-new');
  assert.ok(existsSync(path.join(dir, 'labels.json')));
  assert.equal(readLabels(dir)[k], 'aicode-new');

  // 首尾空格被去掉；超长截断
  setLabel(dir, k, '  spaced  ');
  assert.equal(readLabels(dir)[k], 'spaced');
  setLabel(dir, k, 'x'.repeat(80));
  assert.equal(readLabels(dir)[k].length, MAX_LABEL_CHARS);

  // 空值 → 清除
  setLabel(dir, k, '');
  assert.equal(k in readLabels(dir), false);

  // 改名迁移：旧键消失、新键保留
  setLabel(dir, k, 'keep-me');
  const k2 = labelKey('project', 'default-8c14e7ae', 'renamed.md');
  renameLabel(dir, k, k2);
  const map = readLabels(dir);
  assert.equal(k in map, false, '旧键应被移除');
  assert.equal(map[k2], 'keep-me', '新键应保留标签');

  // 删除清理
  dropLabel(dir, k2);
  assert.deepEqual(readLabels(dir), {});

  // 不同目录的同名文件互不影响
  setLabel(dir, labelKey('project', 'a-11111111', 'x.md'), 'proj-a');
  setLabel(dir, labelKey('project', 'b-22222222', 'x.md'), 'proj-b');
  const two = readLabels(dir);
  assert.equal(two[labelKey('project', 'a-11111111', 'x.md')], 'proj-a');
  assert.equal(two[labelKey('project', 'b-22222222', 'x.md')], 'proj-b');

  // 无标签返回空串（界面据此不显示徽标）
  assert.equal(labelOf(two, labelKey('project', 'c-33333333', 'y.md')), '');

  // 损坏文件不抛异常
  writeFileSync(path.join(dir, 'labels.json'), 'not json');
  assert.deepEqual(readLabels(dir), {});
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log('labels 测试通过');
