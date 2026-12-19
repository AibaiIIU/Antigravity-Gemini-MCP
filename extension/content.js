(() => {
  'use strict';

  /**
   * Read-only DOM selectors for gemini.google.com.
   * Update this table (and sync docs/ARCHITECTURE.md) if Gemini updates its frontend Web Components.
   * STRICT BOUNDARY: Never click buttons, fill textareas, or mutate Gemini's DOM from this script.
   */
  const SELECTORS = {
    turnContainers: [
      'conversation-container',
      '[data-test-id="conversation-turn"]',
      '.conversation-container'
    ],
    userQuery: [
      'user-query',
      '[data-test-id="user-query"]',
      '.user-query-container',
      '.query-text'
    ],
    modelResponse: [
      'model-response',
      '[data-test-id="model-response"]',
      '.model-response-container',
      'response-container'
    ],
    thinkingBlocks: [
      'model-thoughts',
      '[data-test-id*="thought"]',
      '.thoughts-container',
      '.thinking-process',
      'mat-expansion-panel.thoughts-panel'
    ],
    answerBlocks: [
      'message-content',
      '[data-test-id="message-content"]',
      '.model-response-text',
      '.markdown'
    ],
    generatingIndicators: [
      'button[aria-label*="Stop"]',
      'button[aria-label*="停止"]',
      'mat-icon[fonticon="stop"]',
      '[data-test-id="stop-button"]',
      '.loading-spinner',
      '[aria-busy="true"]'
    ]
  };

  const DEBOUNCE_MS = 800;
  let debounceTimer = null;
  let lastSnapshotSignature = '';

  function queryFirst(root, selectorList) {
    for (const sel of selectorList) {
      try {
        const el = root.querySelector(sel);
        if (el) return el;
      } catch {
        // Ignore invalid selector in future browser versions.
      }
    }
    return null;
  }

  function queryAllMerged(root, selectorList) {
    for (const sel of selectorList) {
      try {
        const list = root.querySelectorAll(sel);
        if (list && list.length > 0) return Array.from(list);
      } catch {
        // Ignore invalid selector.
      }
    }
    return [];
  }

  function extractText(el) {
    if (!el) return '';
    return String(el.innerText || el.textContent || '')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function extractAnswerWithoutThinking(responseRoot, thinkingEl) {
    if (!responseRoot) return '';
    const answerEl = queryFirst(responseRoot, SELECTORS.answerBlocks);
    if (answerEl && (!thinkingEl || !thinkingEl.contains(answerEl))) {
      return extractText(answerEl);
    }

    // Fallback: clone only in memory (never mutating live DOM) and strip thinking nodes.
    const clone = responseRoot.cloneNode(true);
    for (const sel of SELECTORS.thinkingBlocks) {
      try {
        clone.querySelectorAll(sel).forEach((node) => node.remove());
      } catch {
        // Ignore invalid selector.
      }
    }
    return extractText(clone);
  }

  function getSessionId() {
    const match = window.location.pathname.match(/\/app\/([a-zA-Z0-9_-]+)/);
    if (match && match[1]) return match[1];
    return 'gemini-active-chat';
  }

  function getChatTitle(turns) {
    const docTitle = String(document.title || '')
      .replace(/\s*[-|]\s*Google Gemini\s*$/i, '')
      .replace(/\s*[-|]\s*Gemini\s*$/i, '')
      .trim();
    if (docTitle && docTitle.toLowerCase() !== 'gemini') {
      return docTitle;
    }
    const firstPrompt = turns.find((t) => t.prompt)?.prompt || '';
    return firstPrompt ? firstPrompt.slice(0, 48) : 'Gemini Chat';
  }

  function detectIsGenerating() {
    for (const sel of SELECTORS.generatingIndicators) {
      try {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) {
          return true;
        }
      } catch {
        // Ignore invalid selector.
      }
    }
    return false;
  }

  function extractTurns() {
    const turns = [];
    const containers = queryAllMerged(document, SELECTORS.turnContainers);

    if (containers.length > 0) {
      for (const container of containers) {
        const queryEl = queryFirst(container, SELECTORS.userQuery);
        const responseEl = queryFirst(container, SELECTORS.modelResponse);
        const thinkingEl = responseEl ? queryFirst(responseEl, SELECTORS.thinkingBlocks) : null;

        const prompt = extractText(queryEl);
        const thinking = extractText(thinkingEl);
        const answer = extractAnswerWithoutThinking(responseEl, thinkingEl);

        if (prompt || thinking || answer) {
          turns.push({
            role: 'exchange',
            prompt,
            thinking,
            answer,
            updatedAt: new Date().toISOString()
          });
        }
      }
      return turns;
    }

    // Fallback when turn containers are absent: pair user-query and model-response lists by index.
    const queries = queryAllMerged(document, SELECTORS.userQuery);
    const responses = queryAllMerged(document, SELECTORS.modelResponse);
    const count = Math.max(queries.length, responses.length);

    for (let i = 0; i < count; i += 1) {
      const queryEl = queries[i] || null;
      const responseEl = responses[i] || null;
      const thinkingEl = responseEl ? queryFirst(responseEl, SELECTORS.thinkingBlocks) : null;

      const prompt = extractText(queryEl);
      const thinking = extractText(thinkingEl);
      const answer = extractAnswerWithoutThinking(responseEl, thinkingEl);

      if (prompt || thinking || answer) {
        turns.push({
          role: 'exchange',
          prompt,
          thinking,
          answer,
          updatedAt: new Date().toISOString()
        });
      }
    }

    return turns;
  }

  function buildSnapshot() {
    const turns = extractTurns();
    const sessionId = getSessionId();
    const title = getChatTitle(turns);
    const isGenerating = detectIsGenerating();

    return {
      sessionId,
      title,
      url: window.location.href,
      isGenerating,
      turns
    };
  }

  function signatureOf(snapshot) {
    return JSON.stringify({
      sessionId: snapshot.sessionId,
      title: snapshot.title,
      isGenerating: snapshot.isGenerating,
      turns: snapshot.turns.map((t) => [t.prompt, t.thinking, t.answer])
    });
  }

  function pushSnapshot(force = false) {
    const snapshot = buildSnapshot();
    const sig = signatureOf(snapshot);
    if (!force && sig === lastSnapshotSignature) {
      return Promise.resolve({ ok: true, skipped: true, turnCount: snapshot.turns.length });
    }
    if (snapshot.turns.length === 0 && !force) {
      return Promise.resolve({ ok: true, skipped: true, turnCount: 0 });
    }
    lastSnapshotSignature = sig;

    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          { type: 'GEMINI_SYNC_SNAPSHOT', payload: snapshot, force },
          (response) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
              return;
            }
            resolve(response || { ok: true, turnCount: snapshot.turns.length });
          }
        );
      } catch (err) {
        resolve({ ok: false, error: err.message });
      }
    });
  }

  function scheduleSync() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      pushSnapshot(false);
    }, DEBOUNCE_MS);
  }

  const observer = new MutationObserver(() => {
    scheduleSync();
  });

  if (document.body) {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'FORCE_SYNC') {
      pushSnapshot(true).then((res) => sendResponse(res));
      return true;
    }
    return false;
  });

  window.addEventListener('gemini-bridge-force-sync', () => {
    pushSnapshot(true).then((res) => {
      window.dispatchEvent(new CustomEvent('gemini-bridge-sync-result', { detail: res }));
    });
  });

  function notifyRefreshBadge() {
    try {
      chrome.runtime.sendMessage({ type: 'REFRESH_OUTBOX_BADGE' }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Ignore extension context invalidation during page reload.
    }
  }

  window.addEventListener('focus', notifyRefreshBadge);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      notifyRefreshBadge();
    }
  });

  // Pre-warm local bridge daemon as soon as gemini.google.com mounts.
  try {
    chrome.runtime.sendMessage({ type: 'ENSURE_DAEMON' }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // Ignore extension context invalidation during page reload.
  }

  notifyRefreshBadge();

  // Initial passive read after idle load.
  setTimeout(() => pushSnapshot(false), 1200);
})();
