const form = document.getElementById("report-form");
const tickerInput = document.getElementById("ticker");
const submitBtn = document.getElementById("submit-btn");
const statusEl = document.getElementById("status");
const chatWindow = document.getElementById("chat-window");

let isRunning = false;
let currentNews = [];
let currentReportAbortController = null;
let currentChatAbortController = null;

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function sanitizeExternalUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "#";
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch (_) {
    return "#";
  }
  return "#";
}

function inlineMarkdown(text) {
  let processed = escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/`(.+?)`/g, "<code>$1</code>");

  // Replace citations like [1]
  processed = processed.replace(/\[(\d+)\]/g, (match, p1) => {
    const idx = parseInt(p1, 10) - 1;
    let url = "#";
    let title = "";
    if (currentNews && currentNews[idx]) {
      url = currentNews[idx].url;
      title = currentNews[idx].title;
    }
    const safeUrl = sanitizeExternalUrl(url);
    return `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="citation" title="${escapeHtml(title)}">${p1}</a>`;
  });

  return processed;
}

function markdownToHtml(markdown) {
  const lines = String(markdown || "").split("\n");
  const out = [];
  let inList = false;
  let inCode = false;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    if (line.startsWith("```")) {
      if (!inCode) {
        out.push("<pre><code>");
        inCode = true;
      } else {
        out.push("</code></pre>");
        inCode = false;
      }
      continue;
    }

    if (inCode) {
      out.push(`${escapeHtml(rawLine)}\n`);
      continue;
    }

    if (!line.trim()) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      continue;
    }

    if (line.startsWith("### ")) {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<h3>${inlineMarkdown(line.slice(4))}</h3>`);
      continue;
    }
    if (line.startsWith("## ")) {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<h2>${inlineMarkdown(line.slice(3))}</h2>`);
      continue;
    }
    if (line.startsWith("# ")) {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<h1>${inlineMarkdown(line.slice(2))}</h1>`);
      continue;
    }

    if (line.startsWith("- ") || line.startsWith("* ")) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inlineMarkdown(line.slice(2))}</li>`);
      continue;
    }

    if (inList) {
      out.push("</ul>");
      inList = false;
    }

    // Parse sentiment keywords to render as styled badges
    let plainText = line.replace(/[*#]/g, '').trim();
    if (plainText === "看涨" || plainText === "📈 看涨" || plainText === "看涨。") {
      out.push(`<div class="sentiment-badge bullish"><span class="emoji">📈</span> 看涨</div>`);
      continue;
    }
    if (plainText === "看跌" || plainText === "📉 看跌" || plainText === "看跌。") {
      out.push(`<div class="sentiment-badge bearish"><span class="emoji">📉</span> 看跌</div>`);
      continue;
    }
    if (plainText === "中性" || plainText === "➖ 中性" || plainText === "中性。") {
      out.push(`<div class="sentiment-badge neutral"><span class="emoji">➖</span> 中性</div>`);
      continue;
    }

    out.push(`<p>${inlineMarkdown(line)}</p>`);
  }

  if (inList) out.push("</ul>");
  if (inCode) out.push("</code></pre>");
  return out.join("\n");
}

window.quickSubmit = function (ticker) {
  if (isRunning) return;
  tickerInput.value = ticker;
  startAnalysis(ticker);
  tickerInput.value = "";
  autoResizeTextarea();
};

function setStatus(text) {
  statusEl.textContent = text || "";
}

function scrollChatToBottom() {
  chatWindow.scrollTop = chatWindow.scrollHeight;
}

function autoResizeTextarea() {
  tickerInput.style.height = "auto";
  tickerInput.style.height = `${Math.max(48, Math.min(tickerInput.scrollHeight, 200))}px`;
}

function addMessage(role, html) {
  const welcomeEl = document.querySelector(".welcome-container");
  if (welcomeEl) {
    welcomeEl.style.display = "none";
  }
  const article = document.createElement("div");
  article.className = `msg msg-${role}`;
  article.innerHTML = `
    <div class="msg-meta"></div>
    <div class="msg-body">${html}</div>
  `;
  chatWindow.appendChild(article);
  scrollChatToBottom();
  return article;
}

function renderInlineTrace(traceElement, traceList) {
  if (!traceList || traceList.length === 0) {
    // traceElement.innerHTML = "Initializing...";
    return;
  }
  const blocks = traceList.map((step) => {
    const thought = escapeHtml(step.thought || "");
    const action = escapeHtml(step.action || "");
    const obs = escapeHtml(step.observation || "");

    let textHTML = "";
    if (thought) textHTML += `<div class="trace-step-text"><strong>${thought}</strong></div>`;
    if (action) textHTML += `<div class="trace-step-text" style="color: var(--text-muted); font-size: 0.8rem; margin-top: 4px;">Action: ${action}</div>`;

    return `
      <div class="trace-step">
        ${textHTML}
      </div>
    `;
  });
  traceElement.innerHTML = blocks.join("");
  scrollChatToBottom();
}

function readSSEBuffer(buffer, onEvent) {
  let start = 0;
  while (true) {
    const idx = buffer.indexOf("\n\n", start);
    if (idx === -1) break;
    const block = buffer.slice(start, idx);
    start = idx + 2;
    const lines = block.split("\n");
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      try {
        onEvent(JSON.parse(line.slice(6)));
      } catch (err) {
        console.warn("Invalid SSE:", err);
      }
    }
  }
  return buffer.slice(start);
}

function setRunningState(running) {
  isRunning = running;
  submitBtn.disabled = running;
  tickerInput.disabled = running;
}

function addAssistantActions(assistantMessage, ticker, getMarkdown) {
  const actions = document.createElement("div");
  actions.className = "msg-actions";
  actions.innerHTML = `
    <button type="button" class="action-chip action-copy" title="复制完整报告">
      <svg class="icon-default" xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16">
        <path d="M4 1.5H3a2 2 0 0 0-2 2V14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V3.5a2 2 0 0 0-2-2h-1v1h1a1 1 0 0 1 1 1V14a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1h1v-1z"/>
        <path d="M9.5 1h-3a.5.5 0 0 0-.5.5v1a.5.5 0 0 0 .5.5h3a.5.5 0 0 0 .5-.5v-1a.5.5 0 0 0-.5-.5zm-3-1A1.5 1.5 0 0 0 5 1.5v1A1.5 1.5 0 0 0 6.5 4h3A1.5 1.5 0 0 0 11 2.5v-1A1.5 1.5 0 0 0 9.5 0h-3z"/>
      </svg>
      <svg class="icon-success" style="display: none; color: #137333;" xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 16 16">
        <path d="M10.97 4.97a.75.75 0 0 1 1.07 1.05l-3.99 4.99a.75.75 0 0 1-1.08.02L4.324 8.384a.75.75 0 1 1 1.06-1.06l2.094 2.093 3.473-4.425a.267.267 0 0 1 .02-.022z"/>
      </svg>
      <span>复制</span>
    </button>

    <button type="button" class="action-chip action-retry" title="重新生成报告">
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16">
        <path fill-rule="evenodd" d="M8 3a5 5 0 1 0 4.546 2.914.5.5 0 0 1 .908-.417A6 6 0 1 1 8 2v1z"/>
        <path d="M8 4.466V.534a.25.25 0 0 1 .41-.192l2.36 1.966c.12.1.12.284 0 .384L8.41 4.658A.25.25 0 0 1 8 4.466z"/>
      </svg>
      <span>重试</span>
    </button>
  `;

  const copyBtn = actions.querySelector(".action-copy");
  const retryBtn = actions.querySelector(".action-retry");

  function triggerSuccessState(btn, originalText) {
    const iconDefault = btn.querySelector('.icon-default');
    const iconSuccess = btn.querySelector('.icon-success');
    const span = btn.querySelector('span');

    if (iconDefault) iconDefault.style.display = 'none';
    if (iconSuccess) iconSuccess.style.display = 'block';
    if (span) span.textContent = '成功';
    btn.classList.add('success-state');

    setTimeout(() => {
      if (iconDefault) iconDefault.style.display = 'block';
      if (iconSuccess) iconSuccess.style.display = 'none';
      if (span) span.textContent = originalText;
      btn.classList.remove('success-state');
    }, 2000);
  }

  copyBtn.addEventListener("click", async () => {
    const content = getMarkdown().trim();
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      triggerSuccessState(copyBtn, "复制");
    } catch {
      setStatus("复制失败");
    }
  });



  retryBtn.addEventListener("click", () => {
    if (isRunning) return;
    startAnalysis(ticker);
  });

  assistantMessage.querySelector(".msg-body").appendChild(actions);
}

async function startAnalysis(rawTicker) {
  const ticker = String(rawTicker || "").trim().split(/\s+/)[0]?.toUpperCase() || "";
  if (!ticker || isRunning) return;

  currentReportAbortController = new AbortController();
  const signal = currentReportAbortController.signal;

  addMessage("user", `<p>${escapeHtml(ticker)}</p>`);

  const assistantMessage = addMessage(
    "assistant",
    `<details class="deep-research" open>
       <summary>
         <div class="icon-spin"></div>
         <svg class="icon-done" xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16">
           <path d="M10.97 4.97a.75.75 0 0 1 1.07 1.05l-3.99 4.99a.75.75 0 0 1-1.08.02L4.324 8.384a.75.75 0 1 1 1.06-1.06l2.094 2.093 3.473-4.425a.267.267 0 0 1 .02-.022z"/>
         </svg>
        <span class="deep-research-status">开始深度研究...</span>
       </summary>
       <div class="deep-research-content">
         <div class="trace-step-text" style="color: var(--text-muted); font-size: 0.8rem;">正在初始化工作流...</div>
       </div>
     </details>
     <div class="report typing-cursor"></div>`
  );

  const reportEl = assistantMessage.querySelector(".report");
  const deepResearchEl = assistantMessage.querySelector(".deep-research");
  const deepResearchContent = assistantMessage.querySelector(".deep-research-content");
  const deepResearchStatus = assistantMessage.querySelector(".deep-research-status");

  setRunningState(true);
  setStatus("");

  const reportForm = document.getElementById("report-form");
  const loadingAction = document.getElementById("loading-action");
  const postReportAction = document.getElementById("post-report-action");

  if (reportForm) reportForm.style.display = "none";
  if (postReportAction) postReportAction.style.display = "none";
  if (loadingAction) loadingAction.style.display = "flex";

  let streamMarkdown = "";
  let isDone = false;
  let renderTick = 0;

  try {
    const resp = await fetch("/api/report/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticker }),
      signal: signal,
    });

    if (!resp.ok || !resp.body) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.detail || "流请求失败");
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = readSSEBuffer(buffer, (eventData) => {
        if (eventData.type === "status") {
          deepResearchStatus.textContent = eventData.message || "运行中...";
          return;
        }

        if (eventData.type === "trace") {
          renderInlineTrace(deepResearchContent, eventData.trace || []);
          return;
        }

        if (eventData.type === "news") {
          currentNews = eventData.news || [];
          return;
        }

        if (eventData.type === "token") {
          streamMarkdown += eventData.token || "";
          const now = Date.now();
          if (now - renderTick > 120) {
            reportEl.innerHTML = markdownToHtml(streamMarkdown);
            renderTick = now;
            scrollChatToBottom();
          }
          return;
        }

        if (eventData.type === "done") {
          isDone = true;
          let finalMarkdown = eventData.report_markdown || streamMarkdown;
          let finalHtml = markdownToHtml(finalMarkdown);

          // Create/Update Session in LocalStorage
          if (!currentSessionId) {
            currentSessionId = generateSessionId();
          }

          sessionsMap[currentSessionId] = {
            id: currentSessionId,
            title: `${ticker} 研究报告`,
            ticker: ticker,
            reportMarkdown: finalMarkdown,
            news: currentNews,
            chatMessages: chatMessages // likely empty on fresh report, but preserving ref
          };
          saveSessions();
          renderSessionList();

          if (currentNews && currentNews.length > 0) {
            let sourcesHtml = `<div class="sources-section">
              <button type="button" class="sources-toggle" onclick="this.parentElement.classList.toggle('open')">
                <svg class="sources-chevron" xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/>
                </svg>
                <span>${currentNews.length} 个来源</span>
              </button>
              <div class="sources-list">`;
            currentNews.forEach((newsItem, index) => {
              const safeUrl = sanitizeExternalUrl(newsItem.url);
              sourcesHtml += `
                <a class="source-item" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(newsItem.title)}">
                  <span class="source-index">${index + 1}</span>
                  <div class="source-details">
                    <span class="source-title">${escapeHtml(newsItem.title)}</span>
                    <span class="source-meta">${escapeHtml(newsItem.source)}</span>
                  </div>
                </a>
              `;
            });
            sourcesHtml += `</div></div>`;
            finalHtml += sourcesHtml;
          }

          reportEl.innerHTML = finalHtml;
          reportEl.classList.remove("typing-cursor");

          deepResearchEl.classList.add("done");
          deepResearchStatus.textContent = "深度研究已完成";
          deepResearchEl.removeAttribute("open");

          const reportForm = document.getElementById("report-form");
          const postReportAction = document.getElementById("post-report-action");
          if (reportForm && postReportAction) {
            reportForm.style.display = "none";
            postReportAction.style.display = "flex";
            showHintBubbleTemporarily();
          }

          scrollChatToBottom();
          return;
        }

        if (eventData.type === "error") {
          throw new Error(eventData.message || "未知的流错误");
        }
      });
    }

    if (!isDone) {
      reportEl.innerHTML = markdownToHtml(streamMarkdown || "数据流意外中断。");
      reportEl.classList.remove("typing-cursor");
    }
  } catch (error) {
    if (error.name === "AbortError") {
      console.log("Report generation aborted intentionally.");
      return; // Exit without showing error if manually aborted
    }
    reportEl.classList.remove("typing-cursor");
    reportEl.innerHTML = `<p style="color: #d12239;">失败：${escapeHtml(error.message)}</p>`;
    deepResearchEl.classList.add("done");
    deepResearchStatus.textContent = "进程已中断";
    deepResearchEl.removeAttribute("open");
  } finally {
    currentReportAbortController = null;
    addAssistantActions(assistantMessage, ticker, () => streamMarkdown);
    setRunningState(false);
    tickerInput.disabled = false;
    tickerInput.focus();

    const loadingAction = document.getElementById("loading-action");
    if (loadingAction) loadingAction.style.display = "none";

    if (!isDone) {
      const reportForm = document.getElementById("report-form");
      if (reportForm) reportForm.style.display = "";
    }
  }
}

tickerInput.addEventListener("input", autoResizeTextarea);
tickerInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    if (isRunning) return;
    const ticker = tickerInput.value.trim();
    if (!ticker) return;
    startAnalysis(ticker);
    tickerInput.value = "";
    autoResizeTextarea();
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isRunning) return;
  const ticker = tickerInput.value.trim();
  if (!ticker) return;
  tickerInput.value = "";
  autoResizeTextarea();

  startAnalysis(ticker);
});

autoResizeTextarea();

/* --- Dynamic Welcome Greeting --- */
function setDynamicGreeting() {
  const greetingEl = document.getElementById("dynamic-greeting");
  if (!greetingEl) return;
  const hour = new Date().getHours();
  let greeting = "你好，";
  if (hour >= 5 && hour < 12) {
    greeting = "早上好，";
  } else if (hour >= 12 && hour < 14) {
    greeting = "中午好，";
  } else if (hour >= 14 && hour < 19) {
    greeting = "下午好，";
  } else {
    greeting = "晚上好，";
  }
  greetingEl.textContent = greeting;
}
setDynamicGreeting();

/* --- Global Session Management --- */
const SESSION_STORAGE_KEY = "finreport_sessions";
let sessionsMap = {}; // id -> sessionData
let currentSessionId = null;

// Session Object Structure:
// {
//   id: string (timestamp),
//   title: string (e.g., "AAPL 研究报告"),
//   ticker: string,
//   reportMarkdown: string,
//   news: Array,
//   chatMessages: Array
// }

let sessionToDelete = null;
let sessionToRename = null;

const deleteModal = document.getElementById("delete-modal");
const modalCancelBtn = document.getElementById("modal-cancel-btn");
const modalDeleteBtn = document.getElementById("modal-delete-btn");
const renameModal = document.getElementById("rename-modal");
const renameInput = document.getElementById("rename-input");
const renameCancelBtn = document.getElementById("rename-cancel-btn");
const renameSaveBtn = document.getElementById("rename-save-btn");

if (modalCancelBtn) {
  modalCancelBtn.addEventListener("click", () => {
    closeDeleteModal();
  });
}

if (modalDeleteBtn) {
  modalDeleteBtn.addEventListener("click", () => {
    if (sessionToDelete) {
      deleteSession(sessionToDelete);
    }
    closeDeleteModal();
  });
}

if (renameCancelBtn) {
  renameCancelBtn.addEventListener("click", () => {
    closeRenameModal();
  });
}

if (renameSaveBtn) {
  renameSaveBtn.addEventListener("click", () => {
    confirmRenameSession();
  });
}

if (renameInput) {
  renameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      confirmRenameSession();
    }
  });
}

function closeDeleteModal() {
  if (deleteModal) {
    deleteModal.style.display = "none";
  }
  sessionToDelete = null;
}

function openDeleteModal(id) {
  sessionToDelete = id;
  if (deleteModal) {
    deleteModal.style.display = "flex";
  }
}

function closeRenameModal() {
  if (renameModal) {
    renameModal.style.display = "none";
  }
  sessionToRename = null;
  if (renameInput) {
    renameInput.value = "";
  }
}

function openRenameModal(id) {
  const session = sessionsMap[id];
  if (!session) return;
  sessionToRename = id;
  if (renameInput) {
    renameInput.value = session.title || "未命名报告";
  }
  if (renameModal) {
    renameModal.style.display = "flex";
  }
  if (renameInput) {
    setTimeout(() => {
      renameInput.focus();
      renameInput.select();
    }, 0);
  }
}

function confirmRenameSession() {
  if (!sessionToRename || !renameInput) return;
  const session = sessionsMap[sessionToRename];
  if (!session) {
    closeRenameModal();
    return;
  }
  const oldTitle = session.title || "未命名报告";
  const newTitle = renameInput.value.trim();
  if (!newTitle) {
    showToast("名称不能为空");
    renameInput.focus();
    return;
  }
  if (newTitle === oldTitle) {
    closeRenameModal();
    return;
  }
  session.title = newTitle;
  saveSessions();
  renderSessionList();
  closeRenameModal();
  showToast("对话名称已更新");
}

function generateSessionId() {
  return Date.now().toString();
}

function loadSessions() {
  try {
    const saved = localStorage.getItem(SESSION_STORAGE_KEY);
    if (saved) {
      sessionsMap = JSON.parse(saved);
    }
  } catch (e) {
    console.error("Failed to load sessions from localStorage", e);
    sessionsMap = {};
  }
  renderSessionList();
}

function saveSessions() {
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(sessionsMap));
  } catch (e) {
    console.error("Failed to save sessions to localStorage", e);
  }
}

function renderSessionList() {
  const listEl = document.getElementById("session-list");
  if (!listEl) return;
  listEl.innerHTML = "";

  // Sort by ID descending (newest first)
  const sortedSessions = Object.values(sessionsMap).sort((a, b) => b.id.localeCompare(a.id));

  sortedSessions.forEach(session => {
    const btn = document.createElement("div");
    btn.className = `session-item ${session.id === currentSessionId ? "active" : ""}`;
    btn.onclick = () => switchSession(session.id);

    // Title span
    const titleSpan = document.createElement("span");
    titleSpan.className = "session-title";
    titleSpan.textContent = session.title || "未命名报告";

    // Ellipsis Menu Container
    const menuContainer = document.createElement("div");
    menuContainer.className = "session-menu-container";
    menuContainer.onclick = (e) => e.stopPropagation(); // prevent triggering switchSession when clicking menu area

    // The Ellipsis Button
    const menuBtn = document.createElement("button");
    menuBtn.className = "session-menu-btn";
    menuBtn.title = "更多选项";
    menuBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16">
        <path d="M3 9.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z"/>
      </svg>
    `;

    // The Dropdown Menu
    const dropdown = document.createElement("div");
    dropdown.className = "session-dropdown";
    dropdown.style.display = "none";

    // Item: Rename
    const renameItem = document.createElement("button");
    renameItem.className = "dropdown-item";
    renameItem.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
      </svg>
      重命名
    `;
    renameItem.addEventListener("click", (e) => {
      e.stopPropagation();
      dropdown.style.display = "none";
      openRenameModal(session.id);
    });

    // Item: Delete
    const deleteItem = document.createElement("button");
    deleteItem.className = "dropdown-item danger";
    deleteItem.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
      </svg>
      删除
    `;
    deleteItem.onclick = (e) => {
      e.stopPropagation();
      dropdown.style.display = "none";
      openDeleteModal(session.id);
    };

    dropdown.appendChild(renameItem);
    dropdown.appendChild(deleteItem);

    menuBtn.onclick = (e) => {
      e.stopPropagation();
      // Close all other dropdowns first
      document.querySelectorAll(".session-dropdown").forEach(el => {
        if (el !== dropdown) el.style.display = "none";
      });
      // Toggle current dropdown
      dropdown.style.display = dropdown.style.display === "none" ? "flex" : "none";
    };

    menuContainer.appendChild(menuBtn);
    menuContainer.appendChild(dropdown);

    btn.appendChild(titleSpan);
    btn.appendChild(menuContainer);
    listEl.appendChild(btn);
  });
}

function deleteSession(id) {
  // Confirmation is now handled inline in renderSessionList
  delete sessionsMap[id];
  saveSessions();
  if (currentSessionId === id) {
    createNewSession(); // return to home if deleted active
  } else {
    renderSessionList();
  }
  showToast("对话已删除");
}

function showHintBubbleTemporarily() {
  const hintBubble = document.querySelector(".hint-bubble");
  if (!hintBubble) return;

  if (hintBubble.fadeTimeout) {
    clearTimeout(hintBubble.fadeTimeout);
  }

  // Remove any conflicting inline styles that would block CSS transition
  hintBubble.style.transition = "none";
  hintBubble.style.opacity = "1";
  hintBubble.style.display = "";

  hintBubble.fadeTimeout = setTimeout(() => {
    hintBubble.style.transition = "opacity 0.6s ease";
    hintBubble.style.opacity = "0";
    setTimeout(() => {
      hintBubble.style.display = "none";
    }, 600);
  }, 3000);
}

function abortOngoingRequests() {
  if (currentReportAbortController) {
    currentReportAbortController.abort();
    currentReportAbortController = null;
  }
  if (currentChatAbortController) {
    currentChatAbortController.abort();
    currentChatAbortController = null;
  }
  setRunningState(false);
  if (chatSubmitBtn) chatSubmitBtn.disabled = false;
  if (chatInput) chatInput.disabled = false;
  if (tickerInput) {
    tickerInput.disabled = false;
    tickerInput.style.height = ""; // Reset inline height logic
  }
}

function createNewSession() {
  abortOngoingRequests();
  currentSessionId = null;
  currentNews = [];
  chatMessages = [];
  activeQuote = null;

  // Clear the main chat window and rebuild welcome UI
  chatWindow.innerHTML = `
    <div class="welcome-container">
      <h2 id="dynamic-greeting">你好，</h2>
      <h2 class="gradient-text">今天我们来分析哪只股票？</h2>
      <div class="quick-actions">
        <button type="button" class="quick-bubble" title="全球最大的GPU制造和AI算力提供商" onclick="quickSubmit('NVDA')">NVDA-英伟达</button>
        <button type="button" class="quick-bubble" title="全球领先的消费电子和软件服务公司" onclick="quickSubmit('AAPL')">AAPL-苹果</button>
        <button type="button" class="quick-bubble" title="全球领先的新能源汽车及清洁能源公司" onclick="quickSubmit('TSLA')">TSLA-特斯拉</button>
        <button type="button" class="quick-bubble" title="中国最大的电子商务和云计算企业" onclick="quickSubmit('BABA')">BABA-阿里巴巴</button>
        <button type="button" class="quick-bubble" title="中国领先的互娱、社交网络与科技公司" onclick="quickSubmit('TCEHY')">TCEHY-腾讯</button>
        <button type="button" class="quick-bubble" title="主打高性价比和社交拼团的创新型跨境电商" onclick="quickSubmit('PDD')">PDD-拼多多</button>
      </div>
    </div>
  `;
  setDynamicGreeting();

  // Reset composer state
  const reportForm = document.getElementById("report-form");
  if (reportForm) reportForm.style.display = "";

  const postReportAction = document.getElementById("post-report-action");
  if (postReportAction) postReportAction.style.display = "none";

  const loadingAction = document.getElementById("loading-action");
  if (loadingAction) loadingAction.style.display = "none";

  // Clear side chat
  renderChatHistory();
  toggleSideChat(false);

  if (quoteStaging) quoteStaging.style.display = 'none';

  renderSessionList();
  tickerInput.value = "";
  tickerInput.focus();
}

// Global click to close session dropdowns
document.addEventListener("click", () => {
  document.querySelectorAll(".session-dropdown").forEach(el => {
    el.style.display = "none";
  });
});

function showToast(message) {
  const toast = document.createElement("div");
  toast.className = "toast-notification";
  toast.textContent = message;
  document.body.appendChild(toast);

  // Fade out and remove after 3s
  setTimeout(() => {
    toast.classList.add("hide");
    setTimeout(() => {
      toast.remove();
    }, 500);
  }, 3000);
}

function switchSession(id) {
  const session = sessionsMap[id];
  if (!session) return;

  abortOngoingRequests();
  currentSessionId = id;

  // Set global states
  currentNews = session.news || [];
  chatMessages = session.chatMessages || [];
  activeQuote = null;
  if (quoteStaging) quoteStaging.style.display = 'none';

  // Rebuild main chat window with completed report
  chatWindow.innerHTML = "";

  // Add user message bubble
  const userMsg = document.createElement("div");
  userMsg.className = "msg msg-user";
  userMsg.innerHTML = `
    <div class="msg-meta"></div>
    <div class="msg-body"><p>${escapeHtml(session.ticker || "")}</p></div>
  `;
  chatWindow.appendChild(userMsg);

  // Build the report HTML
  let finalHtml = markdownToHtml(session.reportMarkdown || "");
  if (currentNews && currentNews.length > 0) {
    let sourcesHtml = `<div class="sources-section">
      <button type="button" class="sources-toggle" onclick="this.parentElement.classList.toggle('open')">
        <svg class="sources-chevron" xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/>
        </svg>
        <span>${currentNews.length} 个来源</span>
      </button>
      <div class="sources-list">`;
    currentNews.forEach((newsItem, index) => {
      const safeUrl = sanitizeExternalUrl(newsItem.url);
      sourcesHtml += `
        <a class="source-item" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(newsItem.title)}">
          <span class="source-index">${index + 1}</span>
          <div class="source-details">
            <span class="source-title">${escapeHtml(newsItem.title)}</span>
            <span class="source-meta">${escapeHtml(newsItem.source)}</span>
          </div>
        </a>
      `;
    });
    sourcesHtml += `</div></div>`;
    finalHtml += sourcesHtml;
  }

  // Add assistant message bubble with completed deep-research + report
  const assistantMsg = document.createElement("div");
  assistantMsg.className = "msg msg-assistant";
  assistantMsg.innerHTML = `
    <div class="msg-meta"></div>
    <div class="msg-body">
      <details class="deep-research done">
        <summary>
          <div class="icon-spin"></div>
          <svg class="icon-done" xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16">
            <path d="M10.97 4.97a.75.75 0 0 1 1.07 1.05l-3.99 4.99a.75.75 0 0 1-1.08.02L4.324 8.384a.75.75 0 1 1 1.06-1.06l2.094 2.093 3.473-4.425a.267.267 0 0 1 .02-.022z"/>
          </svg>
          <span class="deep-research-status">深度研究已完成</span>
        </summary>
        <div class="deep-research-content"></div>
      </details>
      <div class="report">${finalHtml}</div>
    </div>
  `;
  chatWindow.appendChild(assistantMsg);

  // Add action buttons (copy, retry)
  addAssistantActions(assistantMsg, session.ticker, () => session.reportMarkdown || "");

  // UI tweaks for composer
  const reportForm = document.getElementById("report-form");
  const postReportAction = document.getElementById("post-report-action");
  const loadingAction = document.getElementById("loading-action");
  if (reportForm) reportForm.style.display = "none";
  if (postReportAction) {
    postReportAction.style.display = "flex";
    showHintBubbleTemporarily();
  }
  if (loadingAction) loadingAction.style.display = "none";

  // Render active selection in list
  renderSessionList();

  // Render side chat historically
  renderChatHistory();

  scrollChatToBottom();
}

const newSessionBtn = document.getElementById("new-session-btn");
if (newSessionBtn) {
  newSessionBtn.addEventListener("click", createNewSession);
}

// Initialize on load
document.addEventListener("DOMContentLoaded", () => {
  loadSessions();
  // Don't auto-switch unless you want to remember the last session.
  // For now, let's start fresh on full reload unless specifically requested.
});
/* --- Side Panel Chat & Quote Logic --- */
const toggleChatBtn = document.getElementById("toggle-chat-btn");
const closeChatBtn = document.getElementById("close-chat-btn");
const floatingQuoteBtn = document.getElementById("floating-quote-btn");
const quoteStaging = document.getElementById("quote-staging");
const quoteTextEl = document.getElementById("quote-text");
const removeQuoteBtn = document.getElementById("remove-quote-btn");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const chatHistory = document.getElementById("chat-history");
const chatSubmitBtn = document.getElementById("chat-submit-btn");

let chatMessages = [];
let activeQuote = null;

function toggleSideChat(forceState = null) {
  const isCurrentlyOpen = document.body.classList.contains("chat-open");
  const willBeOpen = forceState !== null ? forceState : !isCurrentlyOpen;

  if (willBeOpen) {
    document.body.classList.add("chat-open");
    if (chatInput) chatInput.focus();
  } else {
    document.body.classList.remove("chat-open");
  }

  const openChatActionBtn = document.getElementById("open-chat-action-btn");
  if (openChatActionBtn) {
    if (willBeOpen) {
      openChatActionBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
        关闭右侧对话分析
      `;
      const hintBubble = document.querySelector(".hint-bubble");
      if (hintBubble) hintBubble.style.display = "none";
    } else {
      openChatActionBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
        </svg>
        开启右侧对话分析
      `;
    }
  }
}

// Toggle chat panel
const openChatActionBtn = document.getElementById("open-chat-action-btn");
if (openChatActionBtn) {
  openChatActionBtn.addEventListener("click", () => toggleSideChat());
}
if (closeChatBtn) {
  closeChatBtn.addEventListener("click", () => toggleSideChat(false));
}

// Global text selection listener for reporting
document.addEventListener("mouseup", (e) => {
  setTimeout(() => {
    const selection = window.getSelection();
    const text = selection.toString().trim();

    // Ignore clicks inside the quote button itself
    if (e.target.closest('#floating-quote-btn') || e.target.closest('.side-panel')) {
      return;
    }

    // Check if selection is inside a generated report
    const anchor = selection.anchorNode;
    let isInsideReport = false;
    if (anchor) {
      // Traverse up to see if it's inside a .report element
      let curr = anchor.nodeType === 3 ? anchor.parentNode : anchor;
      while (curr && curr !== document.body) {
        if (curr.classList && curr.classList.contains("report")) {
          isInsideReport = true;
          break;
        }
        curr = curr.parentNode;
      }
    }

    if (text.length > 0 && isInsideReport) {
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();

      floatingQuoteBtn.style.display = 'flex';
      floatingQuoteBtn.style.left = `${rect.left + rect.width / 2}px`;
      floatingQuoteBtn.style.top = `${rect.top + window.scrollY}px`;
    } else {
      floatingQuoteBtn.style.display = 'none';
    }
  }, 10);
});

// Click quote button
if (floatingQuoteBtn) {
  floatingQuoteBtn.addEventListener("click", () => {
    const text = window.getSelection().toString().trim();
    if (text) {
      activeQuote = text;
      quoteTextEl.textContent = text;
      quoteStaging.style.display = 'flex';

      document.body.classList.add("chat-open");

      window.getSelection().removeAllRanges();
      floatingQuoteBtn.style.display = 'none';
      chatInput.focus();
    }
  });
}

if (removeQuoteBtn) {
  removeQuoteBtn.addEventListener("click", () => {
    activeQuote = null;
    quoteStaging.style.display = 'none';
  });
}

const DEFAULT_WELCOME_HTML = `<div class="msg-assistant"><p>您好！报告生成后，您可以划选报告中的段落来向我提问，或者直接在此输入您的疑问。</p></div>`;

function renderChatHistory() {
  chatHistory.innerHTML = "";
  if (chatMessages.length === 0) {
    chatHistory.innerHTML = DEFAULT_WELCOME_HTML;
    return;
  }

  chatMessages.forEach(msg => {
    if (msg.role === "user") {
      appendSideMsg("user", `<p>${escapeHtml(msg.content)}</p>`);
    } else if (msg.role === "assistant") {
      appendSideMsg("assistant", markdownToHtml(msg.content));
    }
  });
}

function appendSideMsg(role, html) {
  const wrap = document.createElement("div");
  wrap.className = `side-msg ${role}`;
  wrap.innerHTML = `<div class="side-msg-bubble">${html}</div>`;
  chatHistory.appendChild(wrap);
  chatHistory.scrollTop = chatHistory.scrollHeight;
  return wrap;
}

if (chatForm) {
  chatForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;

    let userMsgHtml = `<p>${escapeHtml(text)}</p>`;
    if (activeQuote) {
      userMsgHtml = `<div class="side-msg-quote">"${escapeHtml(activeQuote)}"</div>` + userMsgHtml;
    }

    appendSideMsg("user", userMsgHtml);

    const reqPayload = {
      messages: chatMessages.concat({ role: "user", content: text }),
      quote: activeQuote || null
    };

    chatMessages.push({ role: "user", content: text });
    if (currentSessionId && sessionsMap[currentSessionId]) {
      sessionsMap[currentSessionId].chatMessages = chatMessages;
      saveSessions();
    }

    chatInput.value = "";
    activeQuote = null;
    quoteStaging.style.display = 'none';
    chatSubmitBtn.disabled = true;
    chatInput.disabled = true;

    const astMsgDiv = appendSideMsg("assistant", `<div class="typing-indicator">思考中...</div>`);
    const bubble = astMsgDiv.querySelector('.side-msg-bubble');

    currentChatAbortController = new AbortController();
    const signal = currentChatAbortController.signal;

    try {
      const resp = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reqPayload),
        signal: signal
      });

      if (!resp.ok) throw new Error("对话请求失败");

      let curText = "";
      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      bubble.innerHTML = "";

      let chatRenderTick = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = readSSEBuffer(buffer, (eventData) => {
          if (eventData.type === "token") {
            curText += eventData.token || "";
            const now = Date.now();
            if (now - chatRenderTick > 100) {
              bubble.innerHTML = markdownToHtml(curText);
              chatHistory.scrollTop = chatHistory.scrollHeight;
              chatRenderTick = now;
            }
          } else if (eventData.type === "done") {
            bubble.innerHTML = markdownToHtml(curText);
            chatHistory.scrollTop = chatHistory.scrollHeight;
            chatMessages.push({ role: "assistant", content: curText });
            if (currentSessionId && sessionsMap[currentSessionId]) {
              sessionsMap[currentSessionId].chatMessages = chatMessages;
              saveSessions();
            }
          } else if (eventData.type === "error") {
            bubble.innerHTML += `<p style="color:red">错误: ${escapeHtml(eventData.message)}</p>`;
          }
        });
      }
    } catch (err) {
      if (err.name === "AbortError") {
        console.log("Chat aborted intentionally.");
        bubble.closest('.side-msg').remove(); // remove pending bubble if aborted
        return;
      }
      bubble.innerHTML = `<p style="color:red">失败: ${escapeHtml(err.message)}</p>`;
    } finally {
      currentChatAbortController = null;
      chatSubmitBtn.disabled = false;
      chatInput.disabled = false;
      chatInput.focus();
    }
  });

  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      chatForm.dispatchEvent(new Event("submit", { cancelable: true }));
    }
  });
}
