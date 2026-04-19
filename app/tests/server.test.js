const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const HOST = '127.0.0.1';
const PORT = 3213;
const BASE_URL = `http://${HOST}:${PORT}`;
const SERVER_PATH = path.join(__dirname, '..', 'server.js');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServerReady(childProcess) {
  let stderrText = '';

  childProcess.stderr.on('data', (chunk) => {
    stderrText += chunk.toString();
  });

  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (childProcess.exitCode !== null) {
      throw new Error(`server exited early: ${stderrText}`);
    }

    try {
      const response = await fetch(`${BASE_URL}/health`);
      if (response.ok) return;
    } catch {}

    await delay(100);
  }

  throw new Error(`server did not become ready: ${stderrText}`);
}

async function withServer(run) {
  const childProcess = spawn(process.execPath, [SERVER_PATH], {
    cwd: path.dirname(SERVER_PATH),
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServerReady(childProcess);
    await run();
  } finally {
    if (childProcess.exitCode === null) {
      childProcess.kill();
      await new Promise((resolve) => childProcess.once('exit', resolve));
    }
  }
}

test('health 返回预期基础字段', async () => {
  await withServer(async () => {
    const response = await fetch(`${BASE_URL}/health`);
    assert.equal(response.status, 200);

    const payload = await response.json();
    assert.deepEqual(Object.keys(payload).sort(), [
      'chatgpt_connected',
      'conversation_count',
      'name',
      'ok',
      'pending_controls',
      'pending_tasks',
      'service',
      'version',
      'word_addon_origin',
    ]);
    assert.equal(payload.ok, true);
  });
});

test('可以直接创建会话', async () => {
  await withServer(async () => {
    const response = await fetch(`${BASE_URL}/wordgpt/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '本地会话测试' }),
    });

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(typeof payload.conversationId, 'string');
    assert.equal(payload.conversation.title, '本地会话测试');
  });
});
