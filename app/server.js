const http = require('http');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const APP_NAME = 'WordGPT';
const APP_VERSION = packageJson.version || '0.0.0';
const PROJECT_ROOT = path.resolve(__dirname, '..');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const STATIC_DIRS = [
  path.join(__dirname, 'runtime', 'word-addon'),
  path.join(__dirname, 'runtime', 'browser'),
  path.join(PROJECT_ROOT, 'word-addon'),
  path.join(PROJECT_ROOT, 'browser'),
];
const REQUEUE_MS = 45000;
const BROWSER_STALE_MS = 120000;
const CONTROL_TIMEOUT_MS = 10000;

const browserSession = {
  sessionSecret: null,
  connectedAt: null,
  lastSeen: null,
  url: null,
  icon: null,
  version: null,
  currentConversationId: null,
};

const conversations = new Map();
const tasks = new Map();
const queue = [];
const controlQueue = [];
const controlResolvers = new Map();

function now() {
  return Date.now();
}

function normalizeText(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/\u200b/g, '')
    .trim();
}

function scoreResponseText(text) {
  const value = normalizeText(text);
  if (!value) return 0;
  const mathBlocks = (value.match(/\$\$/g) || []).length;
  const codeBlocks = (value.match(/```/g) || []).length;
  const lines = value.split('\n').length;
  return value.length + (mathBlocks * 24) + (codeBlocks * 12) + lines;
}

function chooseBetterResponseText(previousText, nextText) {
  const previous = String(previousText || '');
  const next = String(nextText || '');
  const previousNormalized = normalizeText(previous);
  const nextNormalized = normalizeText(next);

  if (!previousNormalized) return next;
  if (!nextNormalized) return previous;
  if (previousNormalized === nextNormalized) return next.length >= previous.length ? next : previous;
  if (nextNormalized.includes(previousNormalized)) return next;
  if (previousNormalized.includes(nextNormalized)) return previous;

  return scoreResponseText(next) >= scoreResponseText(previous) ? next : previous;
}

function summarize(text, max = 36) {
  const clean = normalizeText(text).replace(/\s+/g, ' ');
  if (!clean) return '新会话';
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

function browserConnected() {
  return Boolean(
    browserSession.sessionSecret
    && browserSession.lastSeen
    && (now() - browserSession.lastSeen < BROWSER_STALE_MS)
  );
}

function touchBrowserSession(sessionSecret) {
  if (browserSession.sessionSecret && browserSession.sessionSecret === sessionSecret) {
    browserSession.lastSeen = now();
    return true;
  }
  return false;
}

function extractBrowserConversationId(url) {
  const match = String(url || '').match(/\/c\/([a-z0-9-]+)/i);
  return match ? match[1] : null;
}

function applyBrowserSnapshot(snapshot = {}) {
  if (snapshot.url) browserSession.url = snapshot.url;
  if (typeof snapshot.icon === 'string') browserSession.icon = snapshot.icon || null;
  if (typeof snapshot.version === 'string') browserSession.version = snapshot.version || null;
  if (snapshot.currentConversationId !== undefined) {
    browserSession.currentConversationId = snapshot.currentConversationId || extractBrowserConversationId(snapshot.url) || null;
  } else if (snapshot.url) {
    browserSession.currentConversationId = extractBrowserConversationId(snapshot.url);
  }
}

function createConversation(title = '新会话') {
  const id = randomUUID().replace(/-/g, '');
  const conversation = {
    id,
    title,
    createdAt: now(),
    updatedAt: now(),
    browserConversationId: null,
    messages: [],
  };
  conversations.set(id, conversation);
  return conversation;
}

function listConversationSummaries() {
  return [...conversations.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((conversation) => {
      const last = conversation.messages[conversation.messages.length - 1] || null;
      const previewMessage = [...conversation.messages].reverse().find((message) => normalizeText(message.content));
      return {
        id: conversation.id,
        title: conversation.title,
        browserConversationId: conversation.browserConversationId || null,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        messageCount: conversation.messages.length,
        lastRole: last?.role || null,
        lastPreview: summarize(previewMessage?.content || conversation.title || ''),
      };
    });
}

function createMessage(role, content = '', extra = {}) {
  return {
    id: randomUUID().replace(/-/g, ''),
    role,
    content,
    createdAt: now(),
    updatedAt: now(),
    state: extra.state || 'done',
    taskId: extra.taskId || null,
    meta: extra.meta || {},
  };
}

function createTask(conversation, userMessage, assistantMessage, prompt) {
  const task = {
    id: randomUUID().replace(/-/g, ''),
    conversationId: conversation.id,
    userMessageId: userMessage.id,
    assistantMessageId: assistantMessage.id,
    prompt,
    status: 'queued',
    response: '',
    error: null,
    createdAt: now(),
    updatedAt: now(),
    leasedUntil: null,
    assignedTo: null,
  };
  tasks.set(task.id, task);
  queue.push(task.id);
  return task;
}

function ensureTaskLease(task) {
  task.leasedUntil = now() + REQUEUE_MS;
  task.updatedAt = now();
}

function compactQueue() {
  const seen = new Set();
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    const taskId = queue[i];
    const task = tasks.get(taskId);
    if (!task || seen.has(taskId) || task.status !== 'queued') {
      queue.splice(i, 1);
      continue;
    }
    seen.add(taskId);
  }
}

function deleteConversationData(conversationId) {
  if (!conversations.has(conversationId)) return false;
  conversations.delete(conversationId);
  for (const [taskId, task] of tasks.entries()) {
    if (task.conversationId === conversationId) tasks.delete(taskId);
  }
  compactQueue();
  return true;
}

function requeueExpiredTasks() {
  const currentTime = now();

  if (browserSession.sessionSecret && browserSession.lastSeen && (currentTime - browserSession.lastSeen > BROWSER_STALE_MS)) {
    browserSession.sessionSecret = null;
    browserSession.lastSeen = null;
    browserSession.currentConversationId = null;
  }

  for (const task of tasks.values()) {
    if (task.status === 'running' && task.leasedUntil && task.leasedUntil < currentTime) {
      task.status = 'queued';
      task.assignedTo = null;
      task.leasedUntil = null;
      queue.push(task.id);
      const conversation = conversations.get(task.conversationId);
      const assistant = conversation?.messages.find((message) => message.id === task.assistantMessageId);
      if (assistant) {
        assistant.state = 'queued';
        assistant.updatedAt = currentTime;
      }
    }
  }

  compactQueue();
}

setInterval(requeueExpiredTasks, 5000).unref();

function json(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function send(res, statusCode, contentType, data, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(data),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(data);
}

function mimeType(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case '.html': return 'text/html; charset=utf-8';
    case '.js': return 'application/javascript; charset=utf-8';
    case '.css': return 'text/css; charset=utf-8';
    case '.json': return 'application/json; charset=utf-8';
    case '.png': return 'image/png';
    case '.svg': return 'image/svg+xml';
    case '.xml': return 'application/xml; charset=utf-8';
    default: return 'application/octet-stream';
  }
}

function safeJoin(baseDir, requestPath) {
  const normalized = path.normalize(requestPath).replace(/^([/\\])+/, '');
  const resolved = path.resolve(baseDir, normalized);
  if (!resolved.startsWith(path.resolve(baseDir))) return null;
  return resolved;
}

function normalizeStaticRequest(pathname) {
  let relative = pathname === '/' ? 'taskpane.html' : pathname.replace(/^\//, '');
  relative = relative.replace(/\\/g, '/');
  if (relative === 'word-addon' || relative === 'word-addon/') relative = 'taskpane.html';
  if (relative === 'browser' || relative === 'browser/') relative = 'chatgpt_bridge.user.js';
  if (relative.startsWith('word-addon/')) relative = relative.slice('word-addon/'.length);
  if (relative.startsWith('browser/')) relative = relative.slice('browser/'.length);
  return relative || 'taskpane.html';
}

function resolveStaticFile(pathname) {
  const relative = normalizeStaticRequest(pathname);
  for (const baseDir of STATIC_DIRS) {
    const candidate = safeJoin(baseDir, relative);
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function serveStatic(res, pathname) {
  const filePath = resolveStaticFile(pathname);
  if (!filePath) return json(res, 404, { error: 'not found' });
  fs.readFile(filePath, (error, data) => {
    if (error) return json(res, 500, { error: 'read failed' });
    return send(res, 200, mimeType(filePath), data);
  });
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let text = '';
    req.on('data', (chunk) => {
      text += chunk.toString('utf8');
      if (text.length > 5 * 1024 * 1024) {
        reject(new Error('request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

function toMarkdownExport(conversation) {
  const lines = [`# ${conversation.title}`, ''];
  for (const message of conversation.messages) {
    lines.push(`## ${message.role === 'user' ? '用户' : 'AI'}`);
    lines.push('');
    lines.push(message.content || '');
    lines.push('');
  }
  return lines.join('\n');
}

function sanitizeFileName(name) {
  const cleaned = String(name || 'conversation')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  return cleaned || 'conversation';
}

function timestampForFile(time = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return [
    time.getFullYear(),
    pad(time.getMonth() + 1),
    pad(time.getDate()),
  ].join('') + '-' + [
    pad(time.getHours()),
    pad(time.getMinutes()),
    pad(time.getSeconds()),
  ].join('');
}

function getDesktopDirectory() {
  const userProfile = process.env.USERPROFILE || ((process.env.HOMEDRIVE || '') + (process.env.HOMEPATH || ''));
  if (!userProfile) throw new Error('desktop directory unavailable');
  return path.join(userProfile, 'Desktop');
}

function ensureUniqueFilePath(filePath) {
  if (!fs.existsSync(filePath)) return filePath;
  const ext = path.extname(filePath);
  const base = filePath.slice(0, -ext.length);
  let counter = 2;
  let candidate = `${base}-${counter}${ext}`;
  while (fs.existsSync(candidate)) {
    counter += 1;
    candidate = `${base}-${counter}${ext}`;
  }
  return candidate;
}

function enqueueControl(type, payload = {}) {
  const control = {
    id: randomUUID().replace(/-/g, ''),
    type,
    payload,
    createdAt: now(),
  };

  const result = new Promise((resolve) => {
    const timeout = setTimeout(() => {
      controlResolvers.delete(control.id);
      resolve({ ok: false, reason: 'timeout' });
    }, CONTROL_TIMEOUT_MS);
    controlResolvers.set(control.id, { resolve, timeout });
  });

  controlQueue.push(control);
  return { control, result };
}

function resolveControl(controlId, result) {
  const entry = controlResolvers.get(controlId);
  if (!entry) return false;
  clearTimeout(entry.timeout);
  controlResolvers.delete(controlId);
  entry.resolve(result);
  return true;
}

async function handleListConversations(res) {
  return json(res, 200, { conversations: listConversationSummaries() });
}

async function handleGetConversation(res, conversationId) {
  const conversation = conversations.get(conversationId);
  if (!conversation) return json(res, 404, { error: 'conversation not found' });
  return json(res, 200, { conversation });
}

async function handleCreateConversation(req, res) {
  const body = await parseJsonBody(req).catch((error) => ({ __error: error.message }));
  if (body.__error) return json(res, 400, { error: body.__error });
  const conversation = createConversation((body.title || '').trim() || '新会话');
  return json(res, 200, {
    conversationId: conversation.id,
    conversation,
    conversations: listConversationSummaries(),
  });
}

async function handlePatchConversation(req, res, conversationId) {
  const conversation = conversations.get(conversationId);
  if (!conversation) return json(res, 404, { error: 'conversation not found' });
  const body = await parseJsonBody(req).catch((error) => ({ __error: error.message }));
  if (body.__error) return json(res, 400, { error: body.__error });

  if (typeof body.title === 'string') {
    conversation.title = body.title.trim() || '新会话';
  }
  if (typeof body.browserConversationId === 'string') {
    conversation.browserConversationId = body.browserConversationId.trim() || null;
  }
  conversation.updatedAt = now();

  return json(res, 200, {
    conversation,
    conversations: listConversationSummaries(),
  });
}

async function handleDeleteConversation(res, conversationId) {
  if (!deleteConversationData(conversationId)) {
    return json(res, 404, { error: 'conversation not found' });
  }
  return json(res, 200, { ok: true, conversations: listConversationSummaries() });
}

async function handleAsk(req, res, conversationId) {
  const body = await parseJsonBody(req).catch((error) => ({ __error: error.message }));
  if (body.__error) return json(res, 400, { error: body.__error });

  const content = normalizeText(body.content || '');
  const bridgePrompt = normalizeText(body.bridgePrompt || '') || content;
  if (!content) return json(res, 400, { error: 'content is required' });

  const conversation = conversations.get(conversationId);
  if (!conversation) return json(res, 404, { error: 'conversation not found' });

  const userMessage = createMessage('user', content);
  conversation.messages.push(userMessage);

  if (conversation.messages.filter((message) => message.role === 'user').length === 1) {
    conversation.title = summarize(content);
  }

  const assistantMessage = createMessage('assistant', '', { state: 'queued' });
  conversation.messages.push(assistantMessage);
  conversation.updatedAt = now();

  const task = createTask(conversation, userMessage, assistantMessage, bridgePrompt);
  assistantMessage.taskId = task.id;
  assistantMessage.state = 'queued';

  return json(res, 200, {
    conversationId: conversation.id,
    taskId: task.id,
    assistantMessageId: assistantMessage.id,
    userMessageId: userMessage.id,
    conversations: listConversationSummaries(),
  });
}

async function handleTaskStatus(res, taskId) {
  const task = tasks.get(taskId);
  if (!task) return json(res, 404, { error: 'task not found' });
  const conversation = conversations.get(task.conversationId);
  const assistant = conversation?.messages.find((message) => message.id === task.assistantMessageId) || null;
  return json(res, 200, {
    task: {
      id: task.id,
      status: task.status,
      text: task.response,
      error: task.error,
      conversationId: task.conversationId,
      assistantMessageId: task.assistantMessageId,
      updatedAt: task.updatedAt,
    },
    conversation: conversation || null,
    assistantMessage: assistant,
  });
}

async function handleExport(res, conversationId, format) {
  const conversation = conversations.get(conversationId);
  if (!conversation) return json(res, 404, { error: 'conversation not found' });

  if (format === 'json') {
    const body = JSON.stringify(conversation, null, 2);
    return send(res, 200, 'application/json; charset=utf-8', body, {
      'Content-Disposition': `attachment; filename="${sanitizeFileName(conversation.title || conversation.id)}.json"`,
    });
  }

  const body = toMarkdownExport(conversation);
  return send(res, 200, 'text/markdown; charset=utf-8', body, {
    'Content-Disposition': `attachment; filename="${sanitizeFileName(conversation.title || conversation.id)}.md"`,
  });
}

async function handleSaveConversation(req, res, conversationId) {
  const conversation = conversations.get(conversationId);
  if (!conversation) return json(res, 404, { error: 'conversation not found' });

  const body = await parseJsonBody(req).catch((error) => ({ __error: error.message }));
  if (body.__error) return json(res, 400, { error: body.__error });

  const directory = typeof body.directory === 'string' ? body.directory.trim() : '';
  const targetDir = directory || getDesktopDirectory();
  const resolvedDir = path.resolve(targetDir);
  fs.mkdirSync(resolvedDir, { recursive: true });

  const fileName = `${sanitizeFileName(conversation.title || conversation.id)}-${timestampForFile()}.md`;
  const fullPath = ensureUniqueFilePath(path.join(resolvedDir, fileName));
  fs.writeFileSync(fullPath, toMarkdownExport(conversation), 'utf8');

  return json(res, 200, { ok: true, path: fullPath, fileName });
}

async function handleSaveAllConversations(req, res) {
  const body = await parseJsonBody(req).catch((error) => ({ __error: error.message }));
  if (body.__error) return json(res, 400, { error: body.__error });

  const directory = typeof body.directory === 'string' ? body.directory.trim() : '';
  const targetDir = directory || getDesktopDirectory();
  const resolvedDir = path.resolve(targetDir);
  fs.mkdirSync(resolvedDir, { recursive: true });

  const files = [];
  const conversationsToSave = [...conversations.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const conversation of conversationsToSave) {
    const stampedName = `${sanitizeFileName(conversation.title || conversation.id)}-${timestampForFile(new Date(conversation.updatedAt || now()))}.md`;
    const fullPath = ensureUniqueFilePath(path.join(resolvedDir, stampedName));
    fs.writeFileSync(fullPath, toMarkdownExport(conversation), 'utf8');
    files.push(fullPath);
  }

  return json(res, 200, {
    ok: true,
    count: files.length,
    directory: resolvedDir,
    files,
  });
}

async function handleNewBrowserChat(res) {
  if (!browserConnected()) return json(res, 200, { ok: false, reason: 'browser_not_connected' });
  const { result } = enqueueControl('newChat');
  return json(res, 200, await result);
}

async function handleDeleteCurrentBrowserChat(res) {
  if (!browserConnected()) return json(res, 200, { ok: false, reason: 'browser_not_connected' });
  const { result } = enqueueControl('deleteCurrentChat');
  return json(res, 200, await result);
}

async function handleOpenBrowserChat(req, res) {
  const body = await parseJsonBody(req).catch((error) => ({ __error: error.message }));
  if (body.__error) return json(res, 400, { error: body.__error });
  const browserConversationId = String(body.browserConversationId || '').trim();
  if (!browserConversationId) return json(res, 400, { error: 'browserConversationId is required' });
  if (!browserConnected()) return json(res, 200, { ok: false, reason: 'browser_not_connected' });
  const { result } = enqueueControl('openChatById', { browserConversationId });
  return json(res, 200, await result);
}

async function handleGetBrowserStatus(res) {
  requeueExpiredTasks();
  return json(res, 200, {
    connected: browserConnected(),
    session: browserSession,
    appVersion: APP_VERSION,
    pendingTasks: queue.length,
    pendingControls: controlQueue.length,
  });
}

async function handleBridge(req, res) {
  const body = await parseJsonBody(req).catch((error) => ({ __error: error.message }));
  if (body.__error) return json(res, 400, { error: body.__error });

  const action = body.action;
  const sessionSecret = body.sessionSecret;

  if (action === 'connect') {
    browserSession.sessionSecret = sessionSecret;
    browserSession.connectedAt = now();
    browserSession.lastSeen = now();
    applyBrowserSnapshot(body);
    return json(res, 200, { status: 'connected' });
  }

  if (action === 'heartbeat') {
    if (!touchBrowserSession(sessionSecret)) {
      return json(res, 200, { error: 'SESSION_EXPIRED' });
    }
    applyBrowserSnapshot(body);
    return json(res, 200, { status: 'alive' });
  }

  if (action === 'disconnect') {
    if (browserSession.sessionSecret === sessionSecret) {
      browserSession.sessionSecret = null;
      browserSession.lastSeen = null;
      browserSession.currentConversationId = null;
    }
    return json(res, 200, { status: 'disconnected' });
  }

  if (action === 'poll') {
    if (!touchBrowserSession(sessionSecret)) {
      return json(res, 200, { error: 'SESSION_EXPIRED' });
    }
    applyBrowserSnapshot(body);
    requeueExpiredTasks();

    if (controlQueue.length) {
      return json(res, 200, { control: controlQueue.shift() });
    }

    const taskId = queue.shift();
    if (!taskId) return json(res, 200, {});

    const task = tasks.get(taskId);
    if (!task || task.status !== 'queued') return json(res, 200, {});

    task.status = 'running';
    task.assignedTo = sessionSecret;
    ensureTaskLease(task);

    const conversation = conversations.get(task.conversationId);
    const assistant = conversation?.messages.find((message) => message.id === task.assistantMessageId);
    if (assistant) {
      assistant.state = 'running';
      assistant.updatedAt = now();
    }

    return json(res, 200, {
      task: {
        id: task.id,
        conversationId: task.conversationId,
        assistantMessageId: task.assistantMessageId,
        prompt: task.prompt,
      },
    });
  }

  if (action === 'controlResult') {
    if (!touchBrowserSession(sessionSecret)) {
      return json(res, 200, { error: 'SESSION_EXPIRED' });
    }
    applyBrowserSnapshot(body);
    resolveControl(body.id, {
      ok: Boolean(body.ok),
      reason: body.reason || null,
      currentConversationId: body.currentConversationId || browserSession.currentConversationId || null,
      url: body.url || browserSession.url || null,
    });
    return json(res, 200, { status: 'ok' });
  }

  if (action === 'update') {
    const task = tasks.get(body.id);
    if (!task) return json(res, 404, { error: 'task not found' });
    if (!touchBrowserSession(sessionSecret)) {
      return json(res, 200, { error: 'SESSION_EXPIRED' });
    }
    if (task.assignedTo && task.assignedTo !== sessionSecret) {
      return json(res, 409, { error: 'task lease mismatch' });
    }

    applyBrowserSnapshot(body);

    const text = String(body.text || '');
    const isDone = Boolean(body.isDone);
    const error = body.error ? String(body.error) : null;

    if ((task.status === 'done' || task.status === 'failed') && !isDone) {
      return json(res, 200, { status: 'ignored' });
    }

    const mergedText = chooseBetterResponseText(task.response, text);
    task.response = mergedText;
    task.error = error;
    task.updatedAt = now();
    if (isDone) {
      task.status = error ? 'failed' : 'done';
      task.leasedUntil = null;
    } else {
      task.status = error ? 'failed' : 'running';
      ensureTaskLease(task);
    }

    const conversation = conversations.get(task.conversationId);
    const assistant = conversation?.messages.find((message) => message.id === task.assistantMessageId);
    if (assistant) {
      assistant.content = mergedText;
      assistant.updatedAt = now();
      assistant.state = error ? 'failed' : (isDone ? 'done' : 'running');
      assistant.meta = { ...(assistant.meta || {}), error };
    }
    if (conversation) {
      if (body.currentConversationId) conversation.browserConversationId = body.currentConversationId;
      conversation.updatedAt = now();
    }

    return json(res, 200, { status: 'ok' });
  }

  return json(res, 400, { error: `unsupported action: ${action}` });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'Cache-Control': 'no-store',
    });
    return res.end();
  }

  try {
    if (req.method === 'GET' && pathname === '/favicon.ico') {
      return send(res, 204, 'image/x-icon', '');
    }

    if (req.method === 'GET' && pathname === '/health') {
      requeueExpiredTasks();
      return json(res, 200, {
        ok: true,
        service: 'wordgpt-bridge',
        name: APP_NAME,
        version: APP_VERSION,
        chatgpt_connected: browserConnected(),
        pending_tasks: queue.length,
        pending_controls: controlQueue.length,
        conversation_count: conversations.size,
        word_addon_origin: `http://localhost:${PORT}`,
      });
    }

    if (req.method === 'GET' && pathname === '/wordgpt/conversations') return handleListConversations(res);
    if (req.method === 'POST' && pathname === '/wordgpt/conversations') return handleCreateConversation(req, res);
    if (req.method === 'GET' && /^\/wordgpt\/conversations\/[^/]+\/?$/.test(pathname)) return handleGetConversation(res, pathname.split('/')[3]);
    if (req.method === 'PATCH' && /^\/wordgpt\/conversations\/[^/]+\/?$/.test(pathname)) return handlePatchConversation(req, res, pathname.split('/')[3]);
    if (req.method === 'DELETE' && /^\/wordgpt\/conversations\/[^/]+\/?$/.test(pathname)) return handleDeleteConversation(res, pathname.split('/')[3]);
    if (req.method === 'POST' && pathname === '/wordgpt/conversations/save-all') return handleSaveAllConversations(req, res);
    if (req.method === 'POST' && /^\/wordgpt\/conversations\/[^/]+\/ask\/?$/.test(pathname)) return handleAsk(req, res, pathname.split('/')[3]);
    if (req.method === 'GET' && /^\/wordgpt\/conversations\/[^/]+\/export\/?$/.test(pathname)) return handleExport(res, pathname.split('/')[3], url.searchParams.get('format') || 'md');
    if (req.method === 'POST' && /^\/wordgpt\/conversations\/[^/]+\/save\/?$/.test(pathname)) return handleSaveConversation(req, res, pathname.split('/')[3]);
    if (req.method === 'GET' && /^\/wordgpt\/tasks\/[^/]+$/.test(pathname)) return handleTaskStatus(res, pathname.split('/').pop());
    if (req.method === 'POST' && pathname === '/wordgpt/browser/new-chat') return handleNewBrowserChat(res);
    if (req.method === 'POST' && pathname === '/wordgpt/browser/delete-current-chat') return handleDeleteCurrentBrowserChat(res);
    if (req.method === 'POST' && pathname === '/wordgpt/browser/open-chat') return handleOpenBrowserChat(req, res);
    if (req.method === 'GET' && pathname === '/wordgpt/browser/status') return handleGetBrowserStatus(res);
    if (req.method === 'POST' && pathname === '/zoterogpt') return handleBridge(req, res);

    return serveStatic(res, pathname);
  } catch (error) {
    return json(res, 500, { error: error.message || 'internal error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`${APP_NAME} bridge v${APP_VERSION} listening at http://${HOST}:${PORT}`);
});
