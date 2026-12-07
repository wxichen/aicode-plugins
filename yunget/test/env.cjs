/**
 * 执行环境侧的下载/上传命令验证。
 *
 * 与 e2e.cjs 的区别：这里不打桩，直接用真实的 aria2c 与 curl 验证
 * `jobs/download.ts` 与 `net/exec.ts` 生成的那两种命令形态能不能实际跑通。
 * 缺 aria2c 或 curl 时跳过对应项，不算失败。
 *
 * 运行：node test/env.cjs
 */
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

/** 与 exec.ts 的 shellQuote 一致。 */
function shellQuote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** 与 download.ts 的 shellPath 一致：`~` 要换成 $HOME 才会展开。 */
function shellPath(value) {
  return value.startsWith('~/') ? `"$HOME"'/${value.slice(2)}'` : shellQuote(value);
}

let passed = 0;
let failed = 0;
let skipped = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  ok   ${name}`);
    })
    .catch((error) => {
      if (error && error.skip) {
        skipped += 1;
        console.log(`  skip ${name}（${error.message}）`);
        return;
      }
      failed += 1;
      console.log(`  FAIL ${name}`);
      console.log('       ' + (error && error.message ? error.message : String(error)));
    });
}

function has(bin) {
  try {
    execFileSync('sh', ['-c', `command -v ${bin}`], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

function run(command, timeoutSec = 120) {
  return new Promise((resolve) => {
    execFile('sh', ['-c', command], { timeout: timeoutSec * 1000 }, (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function skip(message) {
  const error = new Error(message);
  error.skip = true;
  return error;
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yunget-env-'));
  const source = path.join(tmp, 'source.bin');
  const payload = Buffer.alloc(3 * 1024 * 1024);
  for (let i = 0; i < payload.length; i += 1) payload[i] = i % 251;
  fs.writeFileSync(source, payload);

  /** UA 里带 aria2 就 403，用来逼出回退分支。 */
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/form')) {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('latin1');
        const fields = [];
        for (const line of raw.split('\r\n')) {
          const match = /name="([^"]+)"/.exec(line);
          if (match) fields.push(match[1]);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ fields, size: raw.length }));
      });
      return;
    }
    // /slow/ 分块慢发，给「进度体积可见」这类需要观察中间状态的用例。
    if (req.url.startsWith('/slow/')) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(payload.length),
        'Accept-Ranges': 'bytes'
      });
      const step = Math.ceil(payload.length / 8);
      let offset = 0;
      const tick = () => {
        if (offset >= payload.length || res.destroyed) {
          res.end();
          return;
        }
        res.write(payload.subarray(offset, offset + step));
        offset += step;
        setTimeout(tick, 40);
      };
      tick();
      return;
    }
    // /ok/ 端点不卡 UA，专门给要看 aria2 自己行为的用例用。
    if (req.url.startsWith('/ok/')) {
      const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), payload.length - 1) : payload.length - 1;
        const chunk = payload.subarray(start, end + 1);
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(chunk.length),
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${payload.length}`
        });
        res.end(chunk);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(payload.length),
        'Accept-Ranges': 'bytes'
      });
      res.end(payload);
      return;
    }
    const ua = String(req.headers['user-agent'] ?? '');
    if (ua.includes('aria2')) {
      res.writeHead(403);
      res.end('denied');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(payload.length)
    });
    res.end(payload);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    if (!has('aria2c')) throw skip('容器里没有 aria2c');

    console.log('下载引擎');

    await test('aria2c 主路径能把文件完整下下来', async () => {
      const out = path.join(tmp, 'aria.bin');
      const command =
        `set -e; aria2c -q --allow-overwrite=true --auto-file-renaming=false --continue=true ` +
        `--max-connection-per-server=16 --split=16 --min-split-size=1M ` +
        `--header 'User-Agent: test-agent' --header 'Referer: ${base}/' ` +
        `--dir=${JSON.stringify(tmp)} --out=${JSON.stringify(path.basename(out))} ${JSON.stringify(`${base}/file.bin`)}`;
      const result = await run(command);
      assert.equal(result.code, 0, result.stderr);
      assert.ok(fs.existsSync(out), '应生成目标文件');
      assert.equal(fs.statSync(out).size, payload.length);
      assert.ok(fs.readFileSync(out).equals(payload), '内容应与源文件一致');
    });

    await test('aria2c 用 shellPath 传 --dir，~ 会展开到 $HOME 而不是字面目录', async () => {
      // 回归：以前 --dir 用的是 shellQuote，单引号内的 `~` 不展开，
      // aria2 会在工作区下建一个名为 `~` 的目录，把文件写到那里。
      const home = path.join(tmp, 'home-tilde');
      const downloads = path.join(home, 'Downloads');
      fs.mkdirSync(downloads, { recursive: true });
      const script = path.join(tmp, 'tilde.sh');
      fs.writeFileSync(
        script,
        `set -e\n` +
        `aria2c -q --allow-overwrite=true --auto-file-renaming=false --continue=true ` +
        `--dir=${shellPath('~/Downloads')} --out='tilde.bin.part' ` +
        `${shellQuote(`${base}/ok/file.bin`)}\n`
      );
      const result = await run(`HOME=${shellQuote(home)} sh ${shellPath(script)}`);
      assert.equal(result.code, 0, result.stderr);
      assert.ok(fs.existsSync(path.join(downloads, 'tilde.bin.part')), '文件应落到 $HOME/Downloads');
      assert.ok(!fs.existsSync(path.join(tmp, '~')), '不应产生字面量 ~ 目录');
    });

    await test('aria2 关闭预分配：.part 能体现真实下载进度', async () => {
      // 回归：默认 prealloc 会把 .part 一开始就撑到全长，monitor 读到 100%，
      // 界面看起来像秒下。固定 --file-allocation=none 后才能看到真实字节增长。
      //
      // 本地服务太快时采样会全部落到全长，所以这里造一个比 payload 大很多的慢速源，
      // 并且同时用 prealloc 跑一遍做对照：只要 prealloc 一次性就达到全长，
      // 而 none 出现中间体积，就证明参数真的起作用了。
      const big = Buffer.alloc(64 * 1024 * 1024);
      for (let i = 0; i < big.length; i += 4096) big[i] = i % 251;
      const slowServer = http.createServer((req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(big.length),
          'Accept-Ranges': 'bytes'
        });
        const step = Math.ceil(big.length / 20);
        let off = 0;
        const tick = () => {
          if (off >= big.length || res.destroyed) {
            res.end();
            return;
          }
          res.write(big.subarray(off, off + step));
          off += step;
          setTimeout(tick, 60);
        };
        tick();
      });
      await new Promise((resolve) => slowServer.listen(0, '127.0.0.1', resolve));
      const slowUrl = `http://127.0.0.1:${slowServer.address().port}/f.bin`;

      const sample = async (extraArgs, name) => {
        const out = path.join(tmp, name);
        fs.rmSync(out, { force: true });
        const child = require('node:child_process').spawn(
          'aria2c',
          [
            '-q', '--allow-overwrite=true', '--auto-file-renaming=false',
            '--max-connection-per-server=1', '--split=1',
            ...extraArgs,
            `--dir=${tmp}`, `--out=${name}`, slowUrl
          ],
          { stdio: 'ignore' }
        );
        return new Promise((resolve) => {
          const sizes = [];
          const tick = setInterval(() => {
            try {
              sizes.push(fs.statSync(out).size);
            } catch {}
          }, 60);
          child.on('exit', () => {
            clearInterval(tick);
            resolve(sizes);
          });
        });
      };

      try {
        const pre = await sample([], 'pre.bin.part');
        const none = await sample(['--file-allocation=none'], 'none.bin.part');
        assert.ok(pre.some((s) => s === big.length), `预分配应在早期就达到全长，实测：${pre.slice(0, 5)}`);
        assert.ok(
          none.some((s) => s > 0 && s < big.length),
          `none 应出现中间体积，实测：${none.slice(0, 5)}`
        );
      } finally {
        slowServer.close();
        slowServer.closeAllConnections && slowServer.closeAllConnections();
      }
    });

    await test('aria2c 失败时回退 curl，且回退结果完整', async () => {
      const out = path.join(tmp, 'fallback.bin');
      // 复刻 download.ts 的写法：aria2 失败后先清 .part，再 curl 到目标名。
      const command =
        `set -e; aria2c -q --allow-overwrite=true --auto-file-renaming=false --continue=true ` +
        `--dir=${JSON.stringify(tmp)} --out=${JSON.stringify(path.basename(out))} ` +
        `${JSON.stringify(`${base}/file.bin`)} || { code=$?; ` +
        `rm -f ${JSON.stringify(`${out}.part`)}; ` +
        `curl -L --fail --retry 2 --retry-delay 1 -o ${JSON.stringify(out)} ` +
        `${JSON.stringify(`${base}/file.bin`)}; }`;
      const result = await run(command);
      assert.equal(result.code, 0, result.stderr);
      assert.ok(fs.existsSync(out), '回退后应生成目标文件');
      // 这一步是 HANDOFF 里点名的坑：回退分支不 mv 到目标名就会误判失败。
      assert.equal(fs.statSync(out).size, payload.length);
      assert.ok(fs.readFileSync(out).equals(payload), '回退路径也要拿到完整内容');
    });
    await test('aria2c 的并发参数会真实生效', async () => {
      // 回归：参数拼错（如 min-split-size 小于 1M）时 aria2 会直接拒跑，
      // 而本测试要确认「设了 N 就真的开多路连接」。
      const big = path.join(tmp, 'big.bin');
      const data = Buffer.alloc(8 * 1024 * 1024);
      for (let i = 0; i < data.length; i += 1) data[i] = (i * 7) % 256;
      fs.writeFileSync(big, data);

      // 用本地文件服务统计峰值并发连接数。
      let active = 0;
      let peak = 0;
      const concServer = http.createServer((req, res) => {
        active += 1;
        peak = Math.max(peak, active);
        const range = req.headers.range;
        let start = 0;
        let end = data.length - 1;
        const match = /bytes=(\d+)-(\d*)/.exec(range ?? '');
        if (match) {
          start = Number(match[1]);
          if (match[2]) end = Math.min(Number(match[2]), data.length - 1);
        }
        const chunk = data.subarray(start, end + 1);
        res.writeHead(match ? 206 : 200, {
          'Content-Length': String(chunk.length),
          'Accept-Ranges': 'bytes',
          ...(match ? { 'Content-Range': `bytes ${start}-${end}/${data.length}` } : {})
        });
        // 分几次写，让并发有机会重叠。
        const step = Math.max(1, Math.ceil(chunk.length / 8));
        let offset = 0;
        const tick = () => {
          if (offset >= chunk.length) {
            active -= 1;
            res.end();
            return;
          }
          res.write(chunk.subarray(offset, offset + step));
          offset += step;
          setTimeout(tick, 8);
        };
        tick();
      });
      await new Promise((resolve) => concServer.listen(0, '127.0.0.1', resolve));
      const concBase = `http://127.0.0.1:${concServer.address().port}`;

      try {
        const measure = async (n) => {
          peak = 0;
          active = 0;
          const out = path.join(tmp, `conc-${n}.bin`);
          const command =
            `set -e; aria2c -q --allow-overwrite=true --auto-file-renaming=false ` +
            `--continue=true --max-connection-per-server=${n} --split=${n} ` +
            `--min-split-size=1M --dir=${JSON.stringify(tmp)} ` +
            `--out=${JSON.stringify(path.basename(out))} ${JSON.stringify(`${concBase}/big.bin`)}`;
          const result = await run(command);
          assert.equal(result.code, 0, result.stderr);
          assert.equal(fs.statSync(out).size, data.length, '并发下载必须拿到完整文件');
          return peak;
        };

        const peak1 = await measure(1);
        const peak8 = await measure(8);
        // 单连接时不可能出现多路并发；8 路时应明显大于 1。
        assert.equal(peak1, 1, `单连接峰值应为 1，实际 ${peak1}`);
        assert.ok(peak8 > 1, `8 路并发时峰值应大于 1，实际 ${peak8}`);
        assert.ok(peak8 <= 8, `并发不应超过设定值，实际 ${peak8}`);
      } finally {
        concServer.close();
        concServer.closeAllConnections && concServer.closeAllConnections();
      }
    });

    await test('超长中文文件名 + 长直链：脚本方案能跑通', async () => {
      // 回归：早先把整条 curl 命令塞进 host.terminal.run，中文名每个字符 3 字节、
      // 同一路径要出现四次，再加上带签名的直链，会超宿主命令长度上限并报
      // `command too long`。现在改成写脚本 + `sh <路径>`。
      const longName = '墨辰整理书源大全7.5网络导入（禁止倒卖完整版）-超长中文文件名测试用例文件.bin';
      const out = path.join(tmp, longName);
      const temp = `${out}.part`;
      const config = `${out}.curl`;
      const longUrl = `${base}/file.bin?sign=${'a'.repeat(700)}`;

      fs.writeFileSync(config, 'header = "Referer: http://example.com/"\n');

      const script =
        `set -e\n` +
        `T=${shellPath(temp)}\n` +
        `Y=${shellPath(out)}\n` +
        `C=${shellPath(config)}\n` +
        `U=${shellQuote(longUrl)}\n` +
        `curl -L --fail --retry 2 --retry-delay 1 -C - -K "$C" -o "$T" "$U" || {\n` +
        `  code=$?\n` +
        `  if [ "$code" -eq 33 ] || [ "$code" -eq 36 ]; then\n` +
        `    rm -f "$T"\n` +
        `    curl -L --fail --retry 2 --retry-delay 1 -K "$C" -o "$T" "$U"\n` +
        `  else\n` +
        `    rm -f "$T" "$C"; exit "$code"\n` +
        `  fi\n` +
        `}\n` +
        `[ -s "$T" ] || { rm -f "$T" "$C"; echo "下载结果为空"; exit 1; }\n` +
        `mv -f "$T" "$Y"\n` +
        `rm -f "$C" "$0"\n`;

      const scriptPath = path.join(tmp, '.yunget-long.sh');
      fs.writeFileSync(scriptPath, script);

      // 关键：真正交给宿主的命令行只有这么短
      const command = `sh ${shellPath(scriptPath)}`;
      assert.ok(
        Buffer.byteLength(command, 'utf8') < 200,
        `命令行应保持较短，实际 ${Buffer.byteLength(command, 'utf8')} 字节`
      );

      const result = await run(command);
      assert.equal(result.code, 0, result.stderr);
      assert.ok(fs.existsSync(out), '中文长文件名应落盘');
      assert.ok(fs.readFileSync(out).equals(payload), '内容应与源文件一致');
      assert.ok(!fs.existsSync(scriptPath), '脚本执行完应自删');
    });
  } finally {
    console.log('gopeed');


    await test('gopeed 可用时能多连接下载', async () => {
      if (!has('gopeed')) throw skip('容器里没有 gopeed');
      const stage = path.join(tmp, 'gopeed-stage');
      fs.mkdirSync(stage, { recursive: true });
      // 复刻 download.ts 的 gopeed 分支：下到临时目录，再按文件迁移。
      const script =
        `set -e\n` +
        `S=${shellPath(stage)}\n` +
        `Y=${shellPath(path.join(tmp, 'gopeed-out.bin'))}\n` +
        `U=${shellQuote(`${base}/file.bin`)}\n` +
        `mkdir -p "$S"\n` +
        `gopeed -C 8 -D "$S" "$U" >/dev/null 2>&1 || true\n` +
        `F=$(find "$S" -type f -size +0c | head -n 1)\n` +
        `[ -n "$F" ] || exit 1\n` +
        `mv -f "$F" "$Y"\n`;
      const scriptPath = path.join(tmp, '.gopeed.sh');
      fs.writeFileSync(scriptPath, script);
      const result = await run(`sh ${shellPath(scriptPath)}`);
      assert.equal(result.code, 0, result.stderr);
      const out = path.join(tmp, 'gopeed-out.bin');
      assert.ok(fs.existsSync(out), 'gopeed 下完后应迁到目标名');
      assert.ok(fs.readFileSync(out).equals(payload), '内容应与源文件一致');
    });

    await test('gopeed 失败时退出码仍为 0，必须靠文件判成败', async () => {
      if (!has('gopeed')) throw skip('容器里没有 gopeed');
      // 这是实测出来的坑：gopeed 在 404 / 500 / 连接拒绝时退出码都是 0，
      // 只看 `|| curl` 永远不会触发回退。
      const stage = path.join(tmp, 'gopeed-fail');
      fs.mkdirSync(stage, { recursive: true });
      const script =
        `S=${shellPath(stage)}\n` +
        `gopeed -C 4 -D "$S" ${shellQuote('http://127.0.0.1:59999/nope.bin')} >/dev/null 2>&1\n` +
        `echo "gopeed_exit=$?"\n` +
        `find "$S" -type f -size +0c | wc -l`;
      const scriptPath = path.join(tmp, '.gopeed-fail.sh');
      fs.writeFileSync(scriptPath, script);
      const result = await run(`sh ${shellPath(scriptPath)}`);
      const lines = result.stdout.trim().split('\n');
      assert.match(lines[0], /gopeed_exit=0/, 'gopeed 失败时退出码依然是 0');
      assert.equal(lines[lines.length - 1].trim(), '0', '且不会产生任何非空文件');
    });

    if (has('curl')) {
      console.log('远端上传命令');

      /** 复刻 exec.ts 远端分支：字段写进 -K 配置文件，fileField 是变量。 */
      const uploadWith = async (fileField) => {
        const argsFile = path.join(tmp, `${fileField}.args`);
        const bodyFile = path.join(tmp, `${fileField}.body`);
        fs.writeFileSync(
          argsFile,
          [
            '-F "token=TOKEN123"',
            '-F "key=disk/x.rar"',
            `-F "${fileField}=@${source}"`
          ].join('\n') + '\n'
        );
        const command =
          `curl -sS --max-time 60 -K ${JSON.stringify(argsFile)} ` +
          `-o ${JSON.stringify(bodyFile)} -w '%{http_code}' ${JSON.stringify(`${base}/form`)}`;
        const result = await run(command);
        assert.equal(result.code, 0, result.stderr);
        assert.equal(result.stdout.trim(), '200');
        return JSON.parse(fs.readFileSync(bodyFile, 'utf8'));
      };

      await test('postFormFile 远端默认字段名是 file', async () => {
        const received = await uploadWith('file');
        assert.ok(received.fields.includes('file'), '默认 fileField 要生效');
        assert.ok(received.fields.includes('token'), '普通字段要一并发出');
        assert.ok(received.size > payload.length, '应真的带上了文件内容');
      });

      await test('postFormFile 远端会使用传入的 upload_file 字段名', async () => {
        // 蓝奏用 upload_file，不能写死 file——这是 HANDOFF 待确认的点。
        const received = await uploadWith('upload_file');
        assert.ok(received.fields.includes('upload_file'), '自定义 fileField 要生效');
        assert.equal(received.fields.includes('file'), false, '不应残留默认字段名');
      });
    } else {
      skipped += 1;
      console.log('  skip 远端上传命令（容器里没有 curl）');
    }

    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
    process.exit(failed === 0 ? 0 : 1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
