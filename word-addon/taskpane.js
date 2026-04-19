const API_BASE = window.location.origin;
const DEFAULT_PANEL_RATIO = 0.08;
const TOPBAR_FIXED_HEIGHT = 56;
const MIN_COMPOSER_BASE_HEIGHT = 44;
const MIN_MESSAGE_AREA_HEIGHT = 80;
const MIN_PROMPT_MANAGER_LIST_WIDTH = 96;
const MIN_PROMPT_MANAGER_EDITOR_WIDTH = 220;
const PROMPT_MANAGER_RESIZE_HANDLE_WIDTH = 10;
const MAX_DOCUMENT_CHARS = 60000;
const PLACEHOLDER_TEXT = ' ';
const PROMPT_STORAGE_KEY = 'wordChatGPTPromptLibrary';
const TOPBAR_HEIGHT_STORAGE_KEY = 'wordGPTTopbarHeight';
const COMPOSER_HEIGHT_STORAGE_KEY = 'wordGPTComposerPanelHeight';
const LEGACY_COMPOSER_HEIGHT_STORAGE_KEY = 'wordChatGPTComposerShellHeight';
const PROMPT_MANAGER_WIDTH_STORAGE_KEY = 'wordGPTPromptManagerListWidth';
const MATH_OUTPUT_HINT = '如需输出公式，请只输出 LaTeX 原文，并且每个公式都使用 $$...$$ 包裹；不要把公式拆散到普通文本、列表或表格单元格里。';
const MATH_BLOCK_TOKEN_RE = /^@@WORDGPTMATHBLOCK(\d+)@@$/;
const MATH_INLINE_TOKEN_RE = /@@WORDGPTMATHINLINE(\d+)@@/g;

const DEFAULT_PROMPTS = [
  { id: 'rewrite', title: '改写', content: '请对下面内容进行改写，保持原意，提升表达的清晰度和流畅度。' },
  { id: 'expand', title: '扩写', content: '请在保持原意的前提下，对下面内容进行扩写，补充必要细节和逻辑衔接。' },
  { id: 'shorten', title: '缩写', content: '请将下面内容压缩精简，保留关键信息，删除重复和冗余表达。' },
  { id: 'polish', title: '润色', content: '请润色下面内容，使语言更自然、专业，并尽量保留原有结构。' },
  { id: 'summarize', title: '总结', content: '请总结下面内容，提炼重点，并输出清晰的摘要。' },
  { id: 'translate', title: '翻译', content: '请将下面内容翻译成中文，尽量保留原意、格式和术语。' },
];

function readStoredNumber(...keys) {
  for (const key of keys) {
    const value = Number(localStorage.getItem(key));
    if (Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

const state = {
  conversations: [],
  currentConversationId: null,
  currentTaskId: null,
  currentAssistantMessageId: null,
  currentPollTimer: null,
  topbarHeight: readStoredNumber(TOPBAR_HEIGHT_STORAGE_KEY),
  composerPanelHeight: readStoredNumber(COMPOSER_HEIGHT_STORAGE_KEY, LEGACY_COMPOSER_HEIGHT_STORAGE_KEY),
  promptManagerListWidth: readStoredNumber(PROMPT_MANAGER_WIDTH_STORAGE_KEY),
  pollFailureCount: 0,
  isSending: false,
  openMenu: null,
  promptLibrary: [],
  activePromptId: null,
  dragPromptId: null,
  workspaceReady: false,
  bridgeStatusTimer: null,
};

function qs(id) {
  return document.getElementById(id);
}

function qsa(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function safeUrl(url) {
  const text = String(url || '').trim();
  return /^(https?:|data:image\/)/i.test(text) ? text : '#';
}

function shortText(text, max = 36) {
  const value = String(text || '').trim();
  if (!value) return '新会话';
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

function normalizeMathMarkdown(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/\\\[\s*([\s\S]*?)\s*\\\]/g, (_, expr) => `$$\n${expr.trim()}\n$$`)
    .replace(/\\\(\s*([\s\S]*?)\s*\\\)/g, (_, expr) => `$$${expr.trim()}$$`);
}

function looksLikeMathExpression(text) {
  const value = String(text || '').trim();
  if (!value) return false;
  return /\\[A-Za-z]+|[_^{}]|(?:^|[^\w])[=+\-/*<>](?:[^\w]|$)|\b(?:frac|sqrt|sum|int|lim|alpha|beta|gamma|theta|lambda|pi|sigma|omega)\b/i.test(value);
}

function protectMathSegments(text) {
  const blocks = [];
  const inlines = [];

  let source = normalizeMathMarkdown(text);
  source = source.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => {
    const value = String(expr || '').trim();
    if (!value) return '$$$$';
    const token = `@@WORDGPTMATHBLOCK${blocks.length}@@`;
    blocks.push(value);
    return `\n${token}\n`;
  });

  source = source.replace(/(^|[^\\$])\$([^\n$]+?)\$/g, (match, prefix, expr) => {
    if (!looksLikeMathExpression(expr)) return match;
    const value = String(expr || '').trim();
    if (!value) return match;
    const token = `@@WORDGPTMATHINLINE${inlines.length}@@`;
    inlines.push(value);
    return `${prefix}${token}`;
  });

  return { source, blocks, inlines };
}

function renderMathBlock(expression) {
  return `<div class="math-block"><code>$$\n${escapeHtml(expression)}\n$$</code></div>`;
}

function renderMathInline(expression) {
  return `<span class="math-inline"><code>$$${escapeHtml(expression)}$$</code></span>`;
}

function restoreInlineMath(html, inlines = []) {
  return String(html || '').replace(MATH_INLINE_TOKEN_RE, (_, index) => {
    const expression = inlines[Number(index)];
    return expression ? renderMathInline(expression) : '';
  });
}

function renderInlineMarkdown(text, mathState = null) {
  let html = escapeHtml(text);
  html = html.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
    const src = safeUrl(url);
    return src === '#'
      ? escapeHtml(`![${alt}](${url})`)
      : `<img src="${src}" alt="${escapeHtml(alt)}" loading="lazy" />`;
  });
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => (
    `<a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`
  ));
  html = html.replace(/`([^`\n]+)`/g, (_, code) => `<code>${escapeHtml(code)}</code>`);
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  html = html.replace(/(^|[\s(])\*([^*]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  html = html.replace(/(^|[\s(])_([^_]+)_(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  html = html.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  if (mathState) html = restoreInlineMath(html, mathState.inlines);
  return html;
}

function isTableSeparator(line) {
  const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((value) => value.trim());
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function splitTableRow(line) {
  return line.trim().replace(/^\||\|$/g, '').split('|').map((value) => value.trim());
}

function renderTable(lines, mathState = null) {
  const headers = splitTableRow(lines[0]);
  const rows = lines.slice(2).map(splitTableRow);
  return `<div class="table-wrap"><table><thead><tr>${headers.map((cell) => `<th>${renderInlineMarkdown(cell, mathState)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${renderInlineMarkdown(cell, mathState)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function renderList(lines, mathState = null) {
  const ordered = /^\s*\d+\.\s+/.test(lines[0]);
  const tag = ordered ? 'ol' : 'ul';
  const items = lines.map((line) => `<li>${renderInlineMarkdown(line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, ''), mathState)}</li>`).join('');
  return `<${tag}>${items}</${tag}>`;
}

function renderMarkdown(md) {
  const mathState = protectMathSegments(md);
  const source = mathState.source.trim();
  if (!source) return '<p></p>';

  const lines = source.split('\n');
  const html = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    const mathBlockMatch = trimmed.match(MATH_BLOCK_TOKEN_RE);
    if (mathBlockMatch) {
      html.push(renderMathBlock(mathState.blocks[Number(mathBlockMatch[1])] || ''));
      index += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const block = [];
      block.push(line);
      index += 1;
      while (index < lines.length) {
        block.push(lines[index]);
        if (lines[index].trim() === '```') break;
        index += 1;
      }
      const joined = block.join('\n');
      const match = joined.match(/^```([^\n]*)\n([\s\S]*?)\n```$/);
      if (match) {
        html.push(`<pre><code class="language-${escapeHtml(match[1].trim())}">${escapeHtml(match[2])}</code></pre>`);
      } else {
        html.push(`<pre><code>${escapeHtml(joined)}</code></pre>`);
      }
      index += 1;
      continue;
    }

    if (/^#{1,6}\s/.test(trimmed)) {
      const level = Math.min(6, trimmed.match(/^#+/)[0].length);
      html.push(`<h${level}>${renderInlineMarkdown(trimmed.replace(/^#{1,6}\s*/, ''), mathState)}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push('<hr />');
      index += 1;
      continue;
    }

    if (index + 1 < lines.length && line.includes('|') && isTableSeparator(lines[index + 1])) {
      const tableLines = [line, lines[index + 1]];
      let cursor = index + 2;
      while (cursor < lines.length && lines[cursor].trim() && lines[cursor].includes('|')) {
        tableLines.push(lines[cursor]);
        cursor += 1;
      }
      html.push(renderTable(tableLines, mathState));
      index = cursor;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      let cursor = index;
      while (cursor < lines.length && /^\s*>\s?/.test(lines[cursor])) {
        quoteLines.push(lines[cursor].replace(/^\s*>\s?/, ''));
        cursor += 1;
      }
      html.push(`<blockquote>${quoteLines.map((item) => `<p>${renderInlineMarkdown(item, mathState)}</p>`).join('')}</blockquote>`);
      index = cursor;
      continue;
    }

    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
      const listLines = [];
      let cursor = index;
      while (cursor < lines.length && /^\s*(?:[-*+]|\d+\.)\s+/.test(lines[cursor])) {
        listLines.push(lines[cursor]);
        cursor += 1;
      }
      html.push(renderList(listLines, mathState));
      index = cursor;
      continue;
    }

    const paragraphLines = [];
    let cursor = index;
    while (cursor < lines.length) {
      const current = lines[cursor];
      const currentTrimmed = current.trim();
      if (!currentTrimmed) break;
      if (
        /^#{1,6}\s/.test(currentTrimmed)
        || /^(-{3,}|\*{3,}|_{3,})$/.test(currentTrimmed)
        || /^\s*>\s?/.test(current)
        || /^\s*(?:[-*+]|\d+\.)\s+/.test(current)
        || currentTrimmed.startsWith('```')
        || (cursor + 1 < lines.length && current.includes('|') && isTableSeparator(lines[cursor + 1]))
      ) {
        break;
      }
      paragraphLines.push(currentTrimmed);
      cursor += 1;
    }
    html.push(`<p>${paragraphLines.map((item) => renderInlineMarkdown(item, mathState)).join('<br />')}</p>`);
    index = cursor;
  }

  return html.join('\n');
}

function shouldApplyMathOutputHint(text) {
  const value = String(text || '').trim();
  if (!value) return false;
  return /公式|latex|方程|数学|物理|化学|积分|导数|矩阵|向量|定理|证明|热传|热学|磁场|电场|传热|应力|函数|\\|=|\^|_/.test(value);
}

function buildBridgePrompt(text) {
  const value = String(text || '').trim();
  if (!value) return '';
  if (!shouldApplyMathOutputHint(value)) return value;
  return `${value}\n\n[输出要求]\n${MATH_OUTPUT_HINT}`;
}

async function api(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const type = response.headers.get('content-type') || '';
  if (!type.includes('application/json')) return response;
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function createDefaultPrompt(prompt, index) {
  const now = Date.now();
  return {
    id: prompt.id,
    title: prompt.title,
    content: prompt.content,
    sortOrder: index,
    createdAt: now,
    updatedAt: now,
  };
}

function normalizePrompt(prompt, index) {
  const now = Date.now();
  return {
    id: String(prompt.id || `prompt-${now}-${index}`),
    title: String(prompt.title || `Prompt ${index + 1}`).trim() || `Prompt ${index + 1}`,
    content: String(prompt.content || ''),
    sortOrder: Number.isFinite(prompt.sortOrder) ? Number(prompt.sortOrder) : index,
    createdAt: Number(prompt.createdAt) || now,
    updatedAt: Number(prompt.updatedAt) || now,
  };
}

function sortPromptLibrary(prompts) {
  return [...prompts].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.createdAt - b.createdAt;
  }).map((prompt, index) => ({ ...prompt, sortOrder: index }));
}

function loadPromptLibrary() {
  try {
    const raw = localStorage.getItem(PROMPT_STORAGE_KEY);
    if (!raw) {
      state.promptLibrary = DEFAULT_PROMPTS.map(createDefaultPrompt);
      persistPromptLibrary();
      return;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length) throw new Error('invalid prompt library');
    state.promptLibrary = sortPromptLibrary(parsed.map(normalizePrompt));
  } catch {
    state.promptLibrary = DEFAULT_PROMPTS.map(createDefaultPrompt);
    persistPromptLibrary();
  }
  state.activePromptId = state.promptLibrary[0]?.id || null;
}

function persistPromptLibrary() {
  state.promptLibrary = sortPromptLibrary(state.promptLibrary.map(normalizePrompt));
  localStorage.setItem(PROMPT_STORAGE_KEY, JSON.stringify(state.promptLibrary));
  renderPromptMenu();
  renderPromptManager();
}

function getPromptById(promptId) {
  return state.promptLibrary.find((prompt) => prompt.id === promptId) || null;
}

function selectPrompt(promptId) {
  state.activePromptId = promptId;
  renderPromptManager();
}

function renderPromptMenu() {
  const list = qs('promptPresetList');
  if (!list) return;

  if (!state.promptLibrary.length) {
    list.innerHTML = '<div class="prompt-empty">暂无 Prompt</div>';
    return;
  }

  list.innerHTML = sortPromptLibrary(state.promptLibrary).map((prompt) => `
    <button class="prompt-item" type="button" data-prompt-id="${prompt.id}">
      <span class="prompt-title">${escapeHtml(prompt.title)}</span>
      <span class="prompt-preview">${escapeHtml(shortText(prompt.content, 42))}</span>
    </button>
  `).join('');
}

function renderPromptManager() {
  const modal = qs('promptManagerModal');
  if (!modal) return;

  const prompts = sortPromptLibrary(state.promptLibrary);
  if (!state.activePromptId || !getPromptById(state.activePromptId)) {
    state.activePromptId = prompts[0]?.id || null;
  }

  const list = qs('promptManagerList');
  const active = getPromptById(state.activePromptId);
  list.innerHTML = prompts.length
    ? prompts.map((prompt) => `
      <div class="prompt-manager-item${prompt.id === state.activePromptId ? ' active' : ''}" draggable="true" data-prompt-id="${prompt.id}">
        <span class="prompt-title">${escapeHtml(prompt.title)}</span>
      </div>
    `).join('')
    : '<div class="prompt-empty">暂无 Prompt</div>';

  qs('promptTitleField').value = active?.title || '';
  qs('promptContentField').value = active?.content || '';
  qs('deletePromptBtn').disabled = !active;
  qs('savePromptBtn').disabled = !active;
}

function openPromptManager(promptId = state.activePromptId) {
  if (promptId && getPromptById(promptId)) {
    state.activePromptId = promptId;
  } else if (!state.activePromptId && state.promptLibrary.length) {
    state.activePromptId = state.promptLibrary[0].id;
  }
  closeMenus();
  qs('promptManagerModal').hidden = false;
  renderPromptManager();
  applyPromptManagerListWidth(state.promptManagerListWidth, { persist: false });
}

function closePromptManager() {
  qs('promptManagerModal').hidden = true;
}

function applyPromptPreset(promptId) {
  const prompt = getPromptById(promptId);
  if (!prompt) return;
  closeMenus();

  const textarea = qs('promptInput');
  const existing = textarea.value.trim();
  const content = existing || PLACEHOLDER_TEXT;
  const next = `${prompt.content}\n${content}`;
  setComposerValue(next, { selectPlaceholder: !existing });
  setStreamHint(`已装填 Prompt：${prompt.title}`);
}

function ensureConversationShape(conversation) {
  if (!conversation) return null;
  return {
    ...conversation,
    messages: Array.isArray(conversation.messages) ? conversation.messages : [],
  };
}

function mergeConversationSummaries(summaries = [], options = {}) {
  const prune = Boolean(options.prune);
  const merged = [];
  const existingMap = new Map(state.conversations.map((conversation) => [conversation.id, ensureConversationShape(conversation)]));

  for (const summary of summaries) {
    const existing = existingMap.get(summary.id);
    merged.push(ensureConversationShape({
      ...(existing || {}),
      ...summary,
      messages: Array.isArray(summary.messages) ? summary.messages : (existing?.messages || []),
    }));
    existingMap.delete(summary.id);
  }

  if (!prune) {
    for (const leftover of existingMap.values()) merged.push(leftover);
  }
  state.conversations = merged.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  renderHistoryMenu();
}

function getCurrentConversation() {
  return ensureConversationShape(
    state.conversations.find((conversation) => conversation.id === state.currentConversationId) || null
  );
}

function setBridgeStatus(text, tone = 'waiting', title = '') {
  const el = qs('bridgeStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('connected', 'waiting', 'error');
  el.classList.add(tone);
  el.title = title || text;
}

function setStreamHint(text) {
  const el = qs('streamHint');
  const value = String(text || '').trim();
  el.hidden = !value;
  el.textContent = value;
}

function setSending(isSending) {
  state.isSending = Boolean(isSending);
  qs('promptInput').dataset.sending = isSending ? '1' : '0';
}

function updateConversationMeta() {
  const conversation = getCurrentConversation();
  const titleInput = qs('conversationTitleInput');
  const metaEl = qs('conversationMeta');
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];

  if (document.activeElement !== titleInput) {
    titleInput.value = conversation?.title || '新会话';
  }

  if (!conversation) {
    metaEl.textContent = '准备创建新的本地会话';
    return;
  }

  if (!messages.length) {
    metaEl.textContent = '等待发送第一条消息';
    return;
  }

  if (state.currentTaskId) {
    metaEl.textContent = `正在生成 · ${messages.length} 条消息`;
    return;
  }

  metaEl.textContent = `${messages.length} 条消息`;
}

function renderHistoryMenu() {
  const list = qs('historyMenuList');
  if (!list) return;

  const items = [...state.conversations].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!items.length) {
    list.innerHTML = '<div class="history-empty">暂无历史对话</div>';
    return;
  }

  list.innerHTML = items.map((conversation) => `
    <button class="history-item${conversation.id === state.currentConversationId ? ' active' : ''}" type="button" data-conversation-id="${conversation.id}">
      <span class="history-title">${escapeHtml(shortText(conversation.title, 40))}</span>
      <span class="history-preview">${escapeHtml(conversation.lastPreview || '暂无摘要')}</span>
    </button>
  `).join('');
}

function renderMessages() {
  const container = qs('messageList');
  const conversation = getCurrentConversation();
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];

  updateConversationMeta();
  renderHistoryMenu();

  if (!conversation || !messages.length) {
    container.innerHTML = '<div class="empty-state"></div>';
    return;
  }

  container.innerHTML = messages.map((message) => {
    const isAssistant = message.role === 'assistant';
    const bodyHtml = isAssistant
      ? renderMarkdown(message.content || '')
      : `<p>${renderInlineMarkdown(message.content || '')}</p>`;

    const runningHtml = isAssistant && message.state === 'running' && !(message.content || '').trim()
      ? '<div class="typing"><span></span><span></span><span></span></div>'
      : '';

    const errorHtml = message.meta?.error
      ? `<div class="message-error">${escapeHtml(message.meta.error)}</div>`
      : '';

    return `<div class="bubble-row ${isAssistant ? 'assistant' : 'user'}">
      <div class="bubble ${isAssistant ? 'assistant-bubble' : 'user-bubble'} ${message.meta?.error ? 'error' : ''}">
        <div class="rendered">${bodyHtml || '<p></p>'}</div>
        ${runningHtml}
        ${errorHtml}
      </div>
    </div>`;
  }).join('');

  container.scrollTop = container.scrollHeight;
}

function closeMenus() {
  state.openMenu = null;
  const menuPairs = [
    ['promptMenuBtn', 'promptMenu'],
    ['insertMenuBtn', 'insertMenu'],
    ['moreActionsBtn', 'moreActionsMenu'],
    ['historyToggleBtn', 'historyMenu'],
  ];

  for (const [buttonId, menuId] of menuPairs) {
    const button = qs(buttonId);
    const menu = qs(menuId);
    if (button) button.setAttribute('aria-expanded', 'false');
    if (menu) menu.hidden = true;
  }
}

function toggleMenu(name) {
  const mapping = {
    prompt: ['promptMenuBtn', 'promptMenu'],
    insert: ['insertMenuBtn', 'insertMenu'],
    more: ['moreActionsBtn', 'moreActionsMenu'],
    history: ['historyToggleBtn', 'historyMenu'],
  };
  const entry = mapping[name];
  if (!entry) return;
  const [buttonId, menuId] = entry;
  const button = qs(buttonId);
  const menu = qs(menuId);
  const shouldOpen = state.openMenu !== name;
  closeMenus();
  if (!shouldOpen) return;
  state.openMenu = name;
  button.setAttribute('aria-expanded', 'true');
  menu.hidden = false;
  if (name === 'prompt' || name === 'insert') positionComposerMenu(button, menu);
}

function positionComposerMenu(button, menu) {
  const shell = qs('appShell');
  if (!menu || !button || !shell) return;

  const shellRect = shell.getBoundingClientRect();
  const buttonRect = button.getBoundingClientRect();
  const topMargin = 8;
  const sideMargin = 8;
  const availableAbove = Math.max(140, Math.floor(buttonRect.top - shellRect.top - topMargin));
  const availableWidth = Math.max(220, Math.floor(shellRect.right - buttonRect.left - sideMargin));

  menu.style.maxHeight = `${availableAbove}px`;
  menu.style.width = `${Math.min(300, availableWidth)}px`;
}

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function getViewportHeight() {
  const shellHeight = Math.round(qs('appShell')?.getBoundingClientRect().height || 0);
  const documentHeight = Math.round(document.documentElement?.clientHeight || 0);
  return Math.max(shellHeight, documentHeight, 320);
}

function getDefaultPanelHeight() {
  return Math.round(getViewportHeight() * DEFAULT_PANEL_RATIO);
}

function getComposerMinHeight() {
  return Math.max(MIN_COMPOSER_BASE_HEIGHT, getDefaultPanelHeight());
}

function normalizePanelHeights(topHeight = state.topbarHeight, composerHeight = state.composerPanelHeight) {
  const viewportHeight = getViewportHeight();
  const fixedTop = TOPBAR_FIXED_HEIGHT;
  const defaultHeight = getDefaultPanelHeight();
  const minComposer = getComposerMinHeight();
  const minMessageHeight = MIN_MESSAGE_AREA_HEIGHT;

  let nextComposer = Number.isFinite(Number(composerHeight)) && Number(composerHeight) > 0
    ? Math.round(Number(composerHeight))
    : minComposer;

  const composerMax = Math.max(minComposer, viewportHeight - fixedTop - minMessageHeight);
  nextComposer = clampNumber(nextComposer, minComposer, composerMax);

  return {
    top: fixedTop,
    composer: nextComposer,
  };
}

function persistPanelHeights() {
  localStorage.setItem(COMPOSER_HEIGHT_STORAGE_KEY, String(state.composerPanelHeight));
}

function applyShellLayout(topHeight = state.topbarHeight, composerHeight = state.composerPanelHeight, options = {}) {
  const { persist = true } = options;
  const next = normalizePanelHeights(topHeight, composerHeight);
  state.topbarHeight = next.top;
  state.composerPanelHeight = next.composer;

  const appShell = qs('appShell');
  appShell.style.setProperty('--topbar-height', `${next.top}px`);
  appShell.style.setProperty('--composer-height', `${next.composer}px`);

  if (persist) persistPanelHeights();
}

function applyComposerPanelHeight(height, options = {}) {
  applyShellLayout(state.topbarHeight, height, options);
}

function getPromptManagerBodyWidth() {
  const bodyWidth = Math.round(qs('promptManagerBody')?.getBoundingClientRect().width || 0);
  if (bodyWidth > 0) return bodyWidth;

  const cardWidth = Math.round(qs('promptManagerCard')?.getBoundingClientRect().width || 0);
  if (cardWidth > 0) return Math.max(320, cardWidth - 32);

  return Math.max(320, Math.min(window.innerWidth - 28, 640) - 32);
}

function getPromptManagerWidthBounds() {
  const bodyWidth = getPromptManagerBodyWidth();
  const min = MIN_PROMPT_MANAGER_LIST_WIDTH;
  const max = Math.max(min, bodyWidth - MIN_PROMPT_MANAGER_EDITOR_WIDTH - PROMPT_MANAGER_RESIZE_HANDLE_WIDTH);
  return { min, max };
}

function applyPromptManagerListWidth(width = state.promptManagerListWidth, options = {}) {
  const { persist = true } = options;
  const body = qs('promptManagerBody');
  if (!body) return;

  const bounds = getPromptManagerWidthBounds();
  const resolved = Number.isFinite(Number(width)) && Number(width) > 0 ? Number(width) : 112;
  const next = clampNumber(Math.round(resolved), bounds.min, bounds.max);
  state.promptManagerListWidth = next;
  body.style.gridTemplateColumns = `${next}px ${PROMPT_MANAGER_RESIZE_HANDLE_WIDTH}px minmax(0, 1fr)`;

  if (persist) localStorage.setItem(PROMPT_MANAGER_WIDTH_STORAGE_KEY, String(next));
}

function autoResize() {
  qs('promptInput').style.height = '100%';
}

function focusComposer(selectPlaceholder = false) {
  const textarea = qs('promptInput');
  textarea.focus();
  if (!selectPlaceholder) {
    const pos = textarea.value.length;
    textarea.setSelectionRange(pos, pos);
    return;
  }
  const start = textarea.value.indexOf(PLACEHOLDER_TEXT);
  if (start >= 0) {
    textarea.setSelectionRange(start, start + PLACEHOLDER_TEXT.length);
    return;
  }
  const pos = textarea.value.length;
  textarea.setSelectionRange(pos, pos);
}

function setComposerValue(value, options = {}) {
  const textarea = qs('promptInput');
  textarea.value = value;
  autoResize();
  focusComposer(Boolean(options.selectPlaceholder));
}

function appendToComposer(text) {
  const textarea = qs('promptInput');
  const current = textarea.value.trim();
  const next = current
    ? `${textarea.value.replace(/\s+$/, '')}\n\n${text}`
    : text;
  setComposerValue(next);
}

function injectDocumentText(text) {
  const textarea = qs('promptInput');
  if (textarea.value.includes(PLACEHOLDER_TEXT)) {
    setComposerValue(textarea.value.replace(PLACEHOLDER_TEXT, text));
    return;
  }
  appendToComposer(text);
}

function wrapDocumentContent(label, text) {
  return `\n${text}\n\n`;
}

function clampDocumentText(text) {
  const value = String(text || '').replace(/\r/g, '').trim();
  if (!value) return { text: '', truncated: false, count: 0 };
  if (value.length <= MAX_DOCUMENT_CHARS) {
    return { text: value, truncated: false, count: value.length };
  }
  return {
    text: `${value.slice(0, MAX_DOCUMENT_CHARS)}\n\n[内容过长，已截断为前 ${MAX_DOCUMENT_CHARS} 个字符]`,
    truncated: true,
    count: value.length,
  };
}

async function refreshBridgeStatus() {
  try {
    const data = await api('/wordgpt/browser/status');
    const queueText = `队列 ${data.pendingTasks || 0}`;
    if (data.connected) {
      const title = data.session?.version
        ? `网页已连接 · ${queueText} · v${data.session.version}`
        : `网页已连接 · ${queueText}`;
      setBridgeStatus('已连接', 'connected', title);
      return data;
    }
    setBridgeStatus('等待连接', 'waiting', `等待网页连接 · ${queueText}`);
    return data;
  } catch (error) {
    setBridgeStatus('网页连接异常', 'error', error.message || '状态获取失败');
    return null;
  }
}

async function ensureWorkspaceReady() {
  if (state.workspaceReady) return;
  state.workspaceReady = true;
  await loadConversations();
  if (!state.currentConversationId) await createConversation(true);

  if (!state.bridgeStatusTimer) {
    state.bridgeStatusTimer = setInterval(refreshBridgeStatus, 3000);
  }
}

async function loadConversations() {
  const data = await api('/wordgpt/conversations');
  mergeConversationSummaries(data.conversations || [], { prune: true });

  if (!state.currentConversationId && state.conversations.length) {
    await openConversation(state.conversations[0].id);
    return;
  }

  if (state.currentConversationId && !getCurrentConversation()?.messages?.length) {
    await openConversation(state.currentConversationId);
    return;
  }

  renderMessages();
}

async function syncConversationToBrowser(conversation, showHint = true) {
  if (!conversation?.browserConversationId) {
    if (showHint) setStreamHint('该历史对话暂无网页映射，仅查看本地记录');
    return false;
  }
  const result = await api('/wordgpt/browser/open-chat', {
    method: 'POST',
    body: JSON.stringify({ browserConversationId: conversation.browserConversationId }),
  }).catch((error) => ({ ok: false, error: error.message }));

  if (showHint) {
    if (result?.ok) setStreamHint('已同步跳转网页历史对话');
    else setStreamHint(`网页历史跳转失败：${result?.error || '未确认跳转'}`);
  }
  await refreshBridgeStatus();
  return Boolean(result?.ok);
}

async function openConversation(conversationId, options = {}) {
  if (!conversationId) {
    renderMessages();
    return;
  }
  const data = await api(`/wordgpt/conversations/${conversationId}`);
  const index = state.conversations.findIndex((item) => item.id === conversationId);
  const merged = ensureConversationShape({ ...(state.conversations[index] || {}), ...data.conversation });
  if (index >= 0) state.conversations[index] = merged;
  else state.conversations.push(merged);
  state.currentConversationId = conversationId;
  renderMessages();

  if (options.syncBrowser) {
    await syncConversationToBrowser(merged, options.showHint !== false);
  }
}

async function createConversation(syncBrowser = true) {
  if (state.currentTaskId) {
    setStreamHint('当前仍在生成，请稍后再新建对话');
    return null;
  }

  const data = await api('/wordgpt/conversations', {
    method: 'POST',
    body: JSON.stringify({}),
  });

  mergeConversationSummaries(data.conversations || [], { prune: true });
  state.currentConversationId = data.conversationId;
  qs('promptInput').value = '';
  autoResize();
  renderMessages();

  let browserResult = { ok: true };
  if (syncBrowser) {
    browserResult = await api('/wordgpt/browser/new-chat', {
      method: 'POST',
      body: JSON.stringify({}),
    }).catch((error) => ({ ok: false, error: error.message }));
  }

  if (browserResult?.ok) setStreamHint('已创建新会话');
  else setStreamHint(`本地已新建，网页新聊天未确认：${browserResult?.error || '未确认切换'}`);
  await refreshBridgeStatus();
  return getCurrentConversation();
}

async function ensureConversation() {
  if (state.currentConversationId) return getCurrentConversation();
  return createConversation(true);
}

function upsertAssistantMessage(message) {
  const conversation = getCurrentConversation();
  if (!conversation || !message) return;
  if (!Array.isArray(conversation.messages)) conversation.messages = [];
  const index = conversation.messages.findIndex((item) => item.id === message.id);
  if (index >= 0) conversation.messages[index] = message;
  else conversation.messages.push(message);
  conversation.updatedAt = Date.now();
}

function stopTaskPolling() {
  if (state.currentPollTimer) clearInterval(state.currentPollTimer);
  state.currentPollTimer = null;
  state.pollFailureCount = 0;
}

function resetTaskState() {
  setSending(false);
  state.currentTaskId = null;
  state.currentAssistantMessageId = null;
  stopTaskPolling();
}

function startTaskPolling(taskId) {
  stopTaskPolling();
  state.currentPollTimer = setInterval(async () => {
    try {
      const data = await api(`/wordgpt/tasks/${taskId}`);
      state.pollFailureCount = 0;
      const assistantState = data.assistantMessage?.state || '';

      if (data.assistantMessage) {
        upsertAssistantMessage(data.assistantMessage);
        renderMessages();
      }

      if (data.conversation) {
        const index = state.conversations.findIndex((item) => item.id === data.conversation.id);
        if (index >= 0) state.conversations[index] = ensureConversationShape({ ...state.conversations[index], ...data.conversation });
        else state.conversations.push(ensureConversationShape(data.conversation));
      }

      const task = data.task;
      if (task.status === 'done' || assistantState === 'done') {
        setStreamHint('回复已完成');
        resetTaskState();
        await loadConversations();
        await refreshBridgeStatus();
      } else if (task.status === 'failed') {
        setStreamHint(task.error ? `生成失败：${task.error}` : '生成失败');
        resetTaskState();
        await loadConversations();
        await refreshBridgeStatus();
      } else {
        setStreamHint('正在等待网页返回内容');
      }
    } catch (error) {
      state.pollFailureCount += 1;
      if (state.pollFailureCount >= 5) {
        setStreamHint(`轮询失败：${error.message}`);
        resetTaskState();
        await refreshBridgeStatus();
      } else {
        setStreamHint('轮询暂时失败，继续重试');
      }
    }
  }, 500);
}

async function sendPrompt() {
  if (state.isSending || state.currentTaskId) {
    setStreamHint('当前已有生成任务，请等待完成');
    return;
  }

  closeMenus();

  const inputEl = qs('promptInput');
  const input = inputEl.value.trim();
  if (!input) {
    setStreamHint('请先输入内容');
    return;
  }

  setSending(true);

  try {
    const conversation = await ensureConversation();
    const bridgePrompt = buildBridgePrompt(input);
    const data = await api(`/wordgpt/conversations/${conversation.id}/ask`, {
      method: 'POST',
      body: JSON.stringify({ content: input, bridgePrompt }),
    });

    state.currentTaskId = data.taskId;
    state.currentAssistantMessageId = data.assistantMessageId;
    inputEl.value = '';
    autoResize();
    setStreamHint('消息已发送，等待网页回复');
    mergeConversationSummaries(data.conversations || [], { prune: true });
    await openConversation(data.conversationId);
    startTaskPolling(data.taskId);
  } catch (error) {
    setSending(false);
    setStreamHint(`发送失败：${error.message}`);
  }
}

function findLatestAssistantMessage() {
  const conversation = getCurrentConversation();
  return [...(conversation?.messages || [])].reverse().find((item) => item.role === 'assistant' && (item.content || '').trim()) || null;
}

async function insertMessageToWord(message) {
  if (!message) return;
  const html = `<div>${renderMarkdown(message.content || '')}</div>`;
  await Word.run(async (context) => {
    const selection = context.document.getSelection();
    selection.insertHtml(html, Word.InsertLocation.replace);
    await context.sync();
  });
  setStreamHint('已将最新回复插入到 Word');
}

async function insertLatestAssistant() {
  const message = findLatestAssistantMessage();
  if (!message) {
    setStreamHint('当前没有可回插的回复');
    return;
  }
  try {
    await insertMessageToWord(message);
  } catch (error) {
    setStreamHint(`回插失败：${error.message}`);
  }
}

async function getSelectionText() {
  return Word.run(async (context) => {
    const selection = context.document.getSelection();
    selection.load('text');
    await context.sync();
    return String(selection.text || '').trim();
  });
}

async function getParagraphTextAtSelection() {
  return Word.run(async (context) => {
    const selection = context.document.getSelection();
    const paragraph = selection.paragraphs.getFirstOrNullObject();
    paragraph.load('isNullObject,text');
    await context.sync();
    if (paragraph.isNullObject) return '';
    return String(paragraph.text || '').trim();
  });
}

async function getPageTextAtSelection() {
  const supported = Office.context.requirements?.isSetSupported?.('WordApiDesktop', '1.2');
  if (!supported) {
    throw new Error('当前宿主不支持按页读取，请使用“段落”或“全文”');
  }

  return Word.run(async (context) => {
    const selection = context.document.getSelection();
    const page = selection.pages.getFirstOrNullObject();
    page.load('isNullObject');
    await context.sync();
    if (page.isNullObject) return '';

    const range = page.getRange();
    range.load('text');
    await context.sync();
    return String(range.text || '').trim();
  });
}

async function getDocumentText() {
  return Word.run(async (context) => {
    const body = context.document.body;
    body.load('text');
    await context.sync();
    return String(body.text || '').trim();
  });
}

async function fillComposerFromWordSource(label, reader) {
  try {
    const rawText = await reader();
    const payload = clampDocumentText(rawText);
    if (!payload.text) {
      setStreamHint(`${label}为空，未装填`);
      return;
    }
    injectDocumentText(wrapDocumentContent(label, payload.text));
    setStreamHint(payload.truncated
      ? `${label}已装填，原始长度 ${payload.count}，已截断`
      : `${label}已装填到输入框`);
  } catch (error) {
    setStreamHint(`读取${label}失败：${error.message}`);
  }
}

async function fillComposerFromSelection() {
  await fillComposerFromWordSource('选中内容', getSelectionText);
}

async function fillComposerFromParagraph() {
  await fillComposerFromWordSource('所在段落', getParagraphTextAtSelection);
}

async function fillComposerFromPage() {
  await fillComposerFromWordSource('所在页', getPageTextAtSelection);
}

async function fillComposerFromDocument() {
  await fillComposerFromWordSource('全文', getDocumentText);
}

async function handleInsertAction(action) {
  closeMenus();
  const mapping = {
    selection: fillComposerFromSelection,
    paragraph: fillComposerFromParagraph,
    page: fillComposerFromPage,
    document: fillComposerFromDocument,
  };
  const handler = mapping[action];
  if (!handler) return;
  await handler();
}

function buildExportUrl(conversationId) {
  return `${API_BASE}/wordgpt/conversations/${conversationId}/export?format=md`;
}

function triggerMarkdownDownload(conversationId) {
  const anchor = document.createElement('a');
  anchor.href = buildExportUrl(conversationId);
  anchor.target = '_blank';
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function normalizeFilePath(pathname) {
  if (!pathname) return '';
  let value = pathname;
  if (/^file:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      value = decodeURIComponent(parsed.pathname || '');
    } catch {
      value = value.replace(/^file:\/\//i, '');
    }
  }
  if (/^\/[A-Za-z]:/.test(value)) value = value.slice(1);
  return value.replace(/\//g, '\\');
}

function extractDirectoryPath(value) {
  const localPath = normalizeFilePath(value);
  if (!/^[A-Za-z]:\\|^\\\\/.test(localPath)) return '';
  const parts = localPath.split('\\');
  if (parts.length < 2) return '';
  parts.pop();
  return parts.join('\\');
}

async function getDocumentUrl() {
  const documentContext = Office?.context?.document;
  if (documentContext?.url) return documentContext.url;

  if (typeof documentContext?.getFilePropertiesAsync === 'function') {
    return new Promise((resolve) => {
      documentContext.getFilePropertiesAsync((result) => {
        if (result.status !== Office.AsyncResultStatus.Succeeded) {
          resolve('');
          return;
        }
        resolve(result.value?.url || result.value?.fileUrl || '');
      });
    });
  }

  return '';
}

async function saveConversationLegacy() {
  closeMenus();

  const conversation = getCurrentConversation();
  if (!conversation) {
    setStreamHint('当前没有可保存的会话');
    return;
  }

  const url = await getDocumentUrl().catch(() => '');
  const directory = extractDirectoryPath(url);

  if (directory) {
    try {
      const result = await api(`/wordgpt/conversations/${conversation.id}/save`, {
        method: 'POST',
        body: JSON.stringify({ directory }),
      });
      setStreamHint(`已保存到 ${result.path}`);
      return;
    } catch (error) {
      setStreamHint(`保存到文档目录失败，改存桌面：${error.message}`);
    }
  }

  try {
    const result = await api(`/wordgpt/conversations/${conversation.id}/save`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    setStreamHint(`未拿到文档路径，已保存到桌面：${result.path}`);
    return;
  } catch (error) {
    triggerMarkdownDownload(conversation.id);
    setStreamHint(`桌面保存失败，已退回浏览器下载：${error.message}`);
  }
}

async function saveAllConversationsLegacy() {
  closeMenus();

  if (!state.conversations.length) {
    setStreamHint('当前没有可保存的会话');
    return;
  }

  const url = await getDocumentUrl().catch(() => '');
  const directory = extractDirectoryPath(url);

  if (directory) {
    try {
      const result = await api('/wordgpt/conversations/save-all', {
        method: 'POST',
        body: JSON.stringify({ directory }),
      });
      setStreamHint(`已导出 ${result.count} 个会话到 ${result.directory}`);
      return;
    } catch (error) {
      setStreamHint(`导出到文档目录失败，改存桌面：${error.message}`);
    }
  }

  try {
    const result = await api('/wordgpt/conversations/save-all', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    setStreamHint(`已导出 ${result.count} 个会话到 ${result.directory}`);
    return;
  } catch (error) {
    setStreamHint(`保存全部会话失败：${error.message}`);
  }
}

async function saveConversation() {
  closeMenus();

  const conversation = getCurrentConversation();
  if (!conversation) {
    setStreamHint('当前没有可导出的会话');
    return;
  }

  try {
    const result = await api(`/wordgpt/conversations/${conversation.id}/save`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    setStreamHint(`已保存到桌面：${result.path}`);
  } catch (error) {
    triggerMarkdownDownload(conversation.id);
    setStreamHint(`桌面保存失败，已退回浏览器下载：${error.message}`);
  }
}

async function saveAllConversations() {
  closeMenus();

  if (!state.conversations.length) {
    setStreamHint('当前没有可导出的会话');
    return;
  }

  try {
    const result = await api('/wordgpt/conversations/save-all', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    setStreamHint(`已导出 ${result.count} 个会话到 ${result.directory}`);
  } catch (error) {
    setStreamHint(`导出全部会话失败：${error.message}`);
  }
}

async function clearConversation() {
  closeMenus();

  if (state.currentTaskId) {
    setStreamHint('当前仍在生成，请稍后再清空会话');
    return;
  }

  const conversation = getCurrentConversation();
  resetTaskState();

  if (conversation) {
    try {
      const data = await api(`/wordgpt/conversations/${conversation.id}`, {
        method: 'DELETE',
      });
      mergeConversationSummaries(data.conversations || [], { prune: true });
      state.currentConversationId = null;
    } catch (error) {
      setStreamHint(`删除本地会话失败：${error.message}`);
      return;
    }
  }

  const deleteResult = await api('/wordgpt/browser/delete-current-chat', {
    method: 'POST',
    body: JSON.stringify({}),
  }).catch((error) => ({ ok: false, error: error.message }));

  await createConversation(true);

  if (deleteResult?.ok) setStreamHint('已清空当前会话，并同步重置网页聊天');
  else setStreamHint(`本地已清空，网页删除未确认，已尝试切到新聊天：${deleteResult?.error || '删除未确认'}`);
}

async function renameCurrentConversation() {
  const conversation = getCurrentConversation();
  if (!conversation) return;

  const titleInput = qs('conversationTitleInput');
  const nextTitle = titleInput.value.trim() || '新会话';
  if (nextTitle === conversation.title) return;

  try {
    const data = await api(`/wordgpt/conversations/${conversation.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: nextTitle }),
    });
    mergeConversationSummaries(data.conversations || [], { prune: true });
    const index = state.conversations.findIndex((item) => item.id === conversation.id);
    if (index >= 0) state.conversations[index] = ensureConversationShape({ ...state.conversations[index], ...data.conversation });
    renderMessages();
    setStreamHint('会话标题已更新');
  } catch (error) {
    titleInput.value = conversation.title || '新会话';
    setStreamHint(`重命名失败：${error.message}`);
  }
}

async function handleMoreAction(action) {
  if (action === 'editPrompts') {
    openPromptManager();
    return;
  }
  if (action === 'saveAllConversations') {
    await saveAllConversations();
    return;
  }
  if (action === 'saveConversation') {
    await saveConversation();
    return;
  }
  if (action === 'clearConversation') {
    await clearConversation();
  }
}

function movePromptToTarget(dragPromptId, targetPromptId) {
  if (!dragPromptId || !targetPromptId || dragPromptId === targetPromptId) return;
  const prompts = sortPromptLibrary(state.promptLibrary);
  const fromIndex = prompts.findIndex((prompt) => prompt.id === dragPromptId);
  const toIndex = prompts.findIndex((prompt) => prompt.id === targetPromptId);
  if (fromIndex < 0 || toIndex < 0) return;
  const [moved] = prompts.splice(fromIndex, 1);
  prompts.splice(toIndex, 0, moved);
  state.promptLibrary = prompts.map((prompt, index) => ({ ...prompt, sortOrder: index, updatedAt: Date.now() }));
  persistPromptLibrary();
  selectPrompt(dragPromptId);
}

function createPrompt() {
  const prompt = {
    id: `prompt-${Date.now()}`,
    title: '新 Prompt',
    content: '',
    sortOrder: state.promptLibrary.length,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  state.promptLibrary.push(prompt);
  state.activePromptId = prompt.id;
  persistPromptLibrary();
}

function saveActivePrompt() {
  const prompt = getPromptById(state.activePromptId);
  if (!prompt) return;
  prompt.title = qs('promptTitleField').value.trim() || '未命名 Prompt';
  prompt.content = qs('promptContentField').value;
  prompt.updatedAt = Date.now();
  persistPromptLibrary();
  setStreamHint('Prompt 已保存');
  closePromptManager();
}

function deleteActivePrompt() {
  if (!state.activePromptId) return;
  const index = state.promptLibrary.findIndex((prompt) => prompt.id === state.activePromptId);
  if (index < 0) return;
  state.promptLibrary.splice(index, 1);
  state.activePromptId = state.promptLibrary[0]?.id || null;
  persistPromptLibrary();
  setStreamHint('Prompt 已删除');
}

function handleGlobalClick(event) {
  if (event.target.closest('.menu-anchor')) return;
  if (event.target.closest('.modal-card')) return;
  closeMenus();
}

function bindMenuEvents() {
  qs('promptMenuBtn').addEventListener('click', () => toggleMenu('prompt'));
  qs('insertMenuBtn').addEventListener('click', () => toggleMenu('insert'));
  qs('moreActionsBtn').addEventListener('click', () => toggleMenu('more'));
  qs('historyToggleBtn').addEventListener('click', () => toggleMenu('history'));

  qs('promptPresetList').addEventListener('click', (event) => {
    const promptId = event.target.closest('[data-prompt-id]')?.dataset.promptId;
    if (promptId) applyPromptPreset(promptId);
  });

  qs('moreActionsMenu').addEventListener('click', (event) => {
    const action = event.target.closest('[data-menu-action]')?.dataset.menuAction;
    if (action) handleMoreAction(action).catch((error) => {
      setStreamHint(`操作失败：${error.message}`);
    });
  });

  qs('insertMenu').addEventListener('click', (event) => {
    const action = event.target.closest('[data-insert-action]')?.dataset.insertAction;
    if (action) handleInsertAction(action).catch((error) => {
      setStreamHint(`装填失败：${error.message}`);
    });
  });

  qs('historyMenuList').addEventListener('click', (event) => {
    const conversationId = event.target.closest('[data-conversation-id]')?.dataset.conversationId;
    if (!conversationId) return;
    closeMenus();
    openConversation(conversationId, { syncBrowser: true }).catch((error) => {
      setStreamHint(`切换对话失败：${error.message}`);
    });
  });
}

function bindPromptManagerEvents() {
  qs('closePromptManagerBtn').addEventListener('click', closePromptManager);
  qs('newPromptBtn').addEventListener('click', createPrompt);
  qs('savePromptBtn').addEventListener('click', saveActivePrompt);
  qs('deletePromptBtn').addEventListener('click', deleteActivePrompt);
  qs('closePromptManagerBtn').addEventListener('mousedown', (event) => {
    event.stopPropagation();
  });
  qs('promptManagerModal').addEventListener('click', (event) => {
    if (event.target === qs('promptManagerModal')) closePromptManager();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !qs('promptManagerModal').hidden) {
      closePromptManager();
    }
  });

  qs('promptManagerList').addEventListener('click', (event) => {
    const promptId = event.target.closest('[data-prompt-id]')?.dataset.promptId;
    if (promptId) selectPrompt(promptId);
  });

  qs('promptManagerList').addEventListener('dragstart', (event) => {
    const item = event.target.closest('[data-prompt-id]');
    if (!item) return;
    state.dragPromptId = item.dataset.promptId;
    item.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', state.dragPromptId);
  });

  qs('promptManagerList').addEventListener('dragend', (event) => {
    const item = event.target.closest('[data-prompt-id]');
    if (item) item.classList.remove('dragging');
    qsa('.prompt-manager-item.drag-over', qs('promptManagerList')).forEach((node) => node.classList.remove('drag-over'));
  });

  qs('promptManagerList').addEventListener('dragover', (event) => {
    const item = event.target.closest('[data-prompt-id]');
    if (!item) return;
    event.preventDefault();
    qsa('.prompt-manager-item.drag-over', qs('promptManagerList')).forEach((node) => node.classList.remove('drag-over'));
    item.classList.add('drag-over');
  });

  qs('promptManagerList').addEventListener('dragleave', (event) => {
    const item = event.target.closest('[data-prompt-id]');
    if (item) item.classList.remove('drag-over');
  });

  qs('promptManagerList').addEventListener('drop', (event) => {
    const item = event.target.closest('[data-prompt-id]');
    if (!item) return;
    event.preventDefault();
    item.classList.remove('drag-over');
    const dragPromptId = state.dragPromptId || event.dataTransfer.getData('text/plain');
    movePromptToTarget(dragPromptId, item.dataset.promptId);
  });
}

function bindComposerResize() {
  const handle = qs('composerResizeHandle');
  let startY = 0;
  let startHeight = state.composerPanelHeight;
  let dragging = false;

  const onMove = (event) => {
    if (!dragging) return;
    const delta = startY - event.clientY;
    applyComposerPanelHeight(startHeight + delta);
  };

  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    document.body.style.cursor = '';
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  };

  handle.addEventListener('mousedown', (event) => {
    dragging = true;
    startY = event.clientY;
    startHeight = state.composerPanelHeight || getDefaultPanelHeight();
    document.body.style.cursor = 'ns-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    event.preventDefault();
  });
}

function bindPromptManagerResize() {
  const handle = qs('promptManagerResizeHandle');
  let startX = 0;
  let startWidth = state.promptManagerListWidth || 112;
  let dragging = false;

  const onMove = (event) => {
    if (!dragging) return;
    const delta = event.clientX - startX;
    applyPromptManagerListWidth(startWidth + delta);
  };

  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    document.body.style.cursor = '';
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  };

  handle.addEventListener('mousedown', (event) => {
    dragging = true;
    startX = event.clientX;
    startWidth = state.promptManagerListWidth || 112;
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    event.preventDefault();
  });
}

async function init() {
  loadPromptLibrary();
  renderPromptMenu();
  renderPromptManager();
  closePromptManager();
  setStreamHint('');
  setSending(false);
  updateConversationMeta();
  await refreshBridgeStatus();

  qs('newConversationBtn').addEventListener('click', () => {
    createConversation(true).catch((error) => {
      setStreamHint(`新建对话失败：${error.message}`);
    });
  });

  qs('insertSelectionBtn').addEventListener('click', () => {
    fillComposerFromSelection().catch((error) => {
      setStreamHint(`装填失败：${error.message}`);
    });
  });

  qs('insertLatestBtn').addEventListener('click', () => {
    insertLatestAssistant().catch((error) => {
      setStreamHint(`回插失败：${error.message}`);
    });
  });

  bindMenuEvents();
  bindPromptManagerEvents();
  bindComposerResize();
  bindPromptManagerResize();

  const titleInput = qs('conversationTitleInput');
  titleInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      titleInput.blur();
    }
  });
  titleInput.addEventListener('blur', () => {
    renameCurrentConversation().catch((error) => {
      setStreamHint(`重命名失败：${error.message}`);
    });
  });

  const input = qs('promptInput');
  input.addEventListener('input', autoResize);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeMenus();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendPrompt().catch((error) => {
        setSending(false);
        setStreamHint(`发送失败：${error.message}`);
      });
    }
  });

  document.addEventListener('click', handleGlobalClick);

  applyShellLayout(state.topbarHeight, state.composerPanelHeight, { persist: false });
  applyPromptManagerListWidth(state.promptManagerListWidth, { persist: false });
  autoResize();
  window.addEventListener('resize', () => {
    applyShellLayout(state.topbarHeight, state.composerPanelHeight, { persist: false });
    applyPromptManagerListWidth(state.promptManagerListWidth, { persist: false });
    if (state.openMenu === 'prompt' && !qs('promptMenu').hidden) positionComposerMenu(qs('promptMenuBtn'), qs('promptMenu'));
    if (state.openMenu === 'insert' && !qs('insertMenu').hidden) positionComposerMenu(qs('insertMenuBtn'), qs('insertMenu'));
  });
  await ensureWorkspaceReady();
}

Office.onReady(() => {
  init().catch((error) => {
    setStreamHint(`初始化失败：${error.message}`);
    console.error(error);
  });
});
