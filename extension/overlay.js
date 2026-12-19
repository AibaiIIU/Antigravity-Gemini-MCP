(() => {
  'use strict';

  const ROOT_ID = 'gemini-bridge-overlay-root';
  const POLL_INTERVAL_MS = 4000;

  if (document.getElementById(ROOT_ID)) return;

  let showOverlay = true;
  let daemonOnline = false;
  let unreadCount = 0;
  let drawerOpen = false;
  let activeToastItem = null;
  let cachedItems = [];
  let pollTimer = null;
  let toastStatusTimer = null;

  const dismissedToastIds = new Set();
  const seenUnreadIds = new Set();
  const attachmentCache = new Map();

  // Mount directly on documentElement (sibling of document.body) so content.js MutationObserver never fires.
  const host = document.createElement('div');
  host.id = ROOT_ID;
  host.style.cssText = [
    'position: fixed',
    'right: 20px',
    'bottom: 96px',
    'z-index: 2147483647',
    'pointer-events: none',
    'display: flex',
    'flex-direction: column',
    'align-items: flex-end',
    'gap: 8px',
    'font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif'
  ].join(';');

  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    :host {
      color-scheme: dark;
      font-size: 12px;
      color: #e8ecf2;
    }
    * { box-sizing: border-box; }
    .hidden { display: none !important; }

    .capsule {
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 11px;
      border-radius: 999px;
      background: rgba(24, 27, 34, 0.92);
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.38);
      backdrop-filter: blur(10px);
      color: #e8ecf2;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      user-select: none;
      transition: transform 0.14s ease, border-color 0.14s ease, background 0.14s ease;
    }
    .capsule:hover {
      transform: translateY(-1px);
      border-color: rgba(138, 180, 255, 0.55);
      background: rgba(31, 36, 46, 0.96);
    }
    .capsule.has-unread {
      border-color: rgba(76, 141, 255, 0.72);
      box-shadow: 0 6px 22px rgba(76, 141, 255, 0.28);
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #6b7280;
      flex-shrink: 0;
    }
    .dot.online {
      background: #34c759;
      box-shadow: 0 0 6px rgba(52, 199, 89, 0.65);
    }
    .pill-badge {
      min-width: 17px;
      height: 17px;
      padding: 0 5px;
      border-radius: 999px;
      background: #4c8dff;
      color: #fff;
      font-size: 10.5px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      line-height: 1;
    }

    .toast {
      pointer-events: auto;
      width: 300px;
      background: rgba(25, 29, 38, 0.96);
      border: 1px solid rgba(76, 141, 255, 0.52);
      border-radius: 10px;
      padding: 10px;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      backdrop-filter: blur(12px);
      animation: slideUp 0.18s ease-out;
    }
    @keyframes slideUp {
      from { opacity: 0; transform: translateY(8px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .toast-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 4px;
    }
    .toast-tag {
      font-size: 10.5px;
      color: #8ab4ff;
      font-weight: 600;
    }
    .toast-title {
      font-size: 12px;
      font-weight: 600;
      color: #f3f6fb;
      margin-bottom: 4px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .toast-body {
      font-size: 11px;
      color: #c2cad6;
      line-height: 1.4;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      margin-bottom: 8px;
      word-break: break-word;
    }

    .drawer {
      pointer-events: auto;
      width: 340px;
      max-height: 440px;
      display: flex;
      flex-direction: column;
      background: rgba(22, 24, 29, 0.97);
      border: 1px solid #323949;
      border-radius: 12px;
      box-shadow: 0 12px 34px rgba(0, 0, 0, 0.52);
      backdrop-filter: blur(14px);
      overflow: hidden;
      animation: slideUp 0.16s ease-out;
    }
    .drawer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 9px 11px;
      background: rgba(31, 35, 43, 0.95);
      border-bottom: 1px solid #2d3340;
      flex-shrink: 0;
    }
    .drawer-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12.5px;
      font-weight: 600;
      color: #f1f5f9;
    }
    .icon-btn {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: #b4bece;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      padding: 0;
    }
    .icon-btn:hover {
      background: rgba(255, 255, 255, 0.08);
      color: #fff;
    }
    .drawer-list {
      flex: 1;
      overflow-y: auto;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .empty {
      color: #98a2b3;
      font-size: 11.5px;
      line-height: 1.5;
      padding: 12px 4px;
      text-align: center;
    }

    .item {
      background: #1b1f27;
      border: 1px solid #2e3545;
      border-radius: 8px;
      padding: 8px;
    }
    .item.unread {
      border-color: #3f6ec4;
    }
    .item-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 4px;
    }
    .item-title {
      font-weight: 600;
      font-size: 12px;
      color: #f3f6fb;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .item-time {
      font-size: 10px;
      color: #98a2b3;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .item-preview {
      font-size: 11px;
      color: #c2cad6;
      background: #121418;
      border: 1px solid #262b36;
      border-radius: 5px;
      padding: 6px;
      max-height: 82px;
      overflow-y: auto;
      white-space: pre-wrap;
      word-break: break-word;
      margin-bottom: 6px;
      line-height: 1.4;
    }

    .att-list {
      display: flex;
      flex-direction: column;
      gap: 5px;
      margin-bottom: 6px;
    }
    .att-row {
      display: flex;
      align-items: center;
      gap: 6px;
      background: #222732;
      border: 1px solid #2f3646;
      border-radius: 5px;
      padding: 4px 6px;
    }
    .att-thumb {
      width: 36px;
      height: 36px;
      object-fit: cover;
      border-radius: 4px;
      border: 1px solid #353d4e;
      background: #111;
      flex-shrink: 0;
    }
    .att-info {
      flex: 1;
      min-width: 0;
    }
    .att-name {
      font-size: 11px;
      color: #e8ecf2;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .att-size {
      font-size: 10px;
      color: #98a2b3;
    }

    .btn-row {
      display: flex;
      gap: 5px;
      align-items: center;
    }
    button.btn {
      flex: 1;
      padding: 5px 8px;
      border-radius: 6px;
      border: 1px solid #323949;
      background: #2a303c;
      color: #e8ecf2;
      cursor: pointer;
      font-size: 11px;
      white-space: nowrap;
    }
    button.btn:hover { opacity: 0.92; }
    button.btn.primary {
      background: #4c8dff;
      border-color: #4c8dff;
      color: #fff;
      font-weight: 600;
    }
    button.btn.compact {
      flex: 0 0 auto;
      padding: 4px 6px;
      font-size: 10.5px;
    }
    button.btn.danger {
      color: #ff9a9a;
    }

    .drawer-footer {
      padding: 7px 10px;
      border-top: 1px solid #2d3340;
      background: rgba(25, 29, 36, 0.96);
      display: flex;
      flex-direction: column;
      gap: 5px;
      flex-shrink: 0;
    }
    .status-bar {
      font-size: 11px;
      color: #34c759;
      min-height: 14px;
      line-height: 1.35;
      word-break: break-word;
    }
    .status-bar.err { color: #ff6b6b; }
    .status-bar.muted { color: #98a2b3; }
  `;
  shadow.appendChild(style);

  // Toast container (shown when a new unread item arrives while drawer is collapsed).
  const toastEl = document.createElement('div');
  toastEl.className = 'toast hidden';
  shadow.appendChild(toastEl);

  // Expanded drawer container.
  const drawerEl = document.createElement('div');
  drawerEl.className = 'drawer hidden';

  const drawerHeader = document.createElement('div');
  drawerHeader.className = 'drawer-header';
  const drawerTitleWrap = document.createElement('div');
  drawerTitleWrap.className = 'drawer-title';
  const drawerTitleText = document.createElement('span');
  drawerTitleText.textContent = 'Antigravity 回传箱';
  const drawerUnreadPill = document.createElement('span');
  drawerUnreadPill.className = 'pill-badge hidden';
  drawerTitleWrap.appendChild(drawerTitleText);
  drawerTitleWrap.appendChild(drawerUnreadPill);

  const headerActions = document.createElement('div');
  headerActions.className = 'btn-row';
  const refreshBtn = document.createElement('button');
  refreshBtn.className = 'icon-btn';
  refreshBtn.title = '刷新';
  refreshBtn.textContent = '↻';
  const closeBtn = document.createElement('button');
  closeBtn.className = 'icon-btn';
  closeBtn.title = '收起';
  closeBtn.textContent = '−';
  headerActions.appendChild(refreshBtn);
  headerActions.appendChild(closeBtn);
  drawerHeader.appendChild(drawerTitleWrap);
  drawerHeader.appendChild(headerActions);
  drawerEl.appendChild(drawerHeader);

  const drawerListEl = document.createElement('div');
  drawerListEl.className = 'drawer-list';
  drawerEl.appendChild(drawerListEl);

  const drawerFooter = document.createElement('div');
  drawerFooter.className = 'drawer-footer';
  const statusBarEl = document.createElement('div');
  statusBarEl.className = 'status-bar muted';
  statusBarEl.textContent = '点击「复制正文」后回到输入框按 Ctrl+V。';
  const syncBtn = document.createElement('button');
  syncBtn.className = 'btn';
  syncBtn.textContent = '同步当前对话';
  drawerFooter.appendChild(statusBarEl);
  drawerFooter.appendChild(syncBtn);
  drawerEl.appendChild(drawerFooter);

  shadow.appendChild(drawerEl);

  // Collapsed capsule button.
  const capsuleEl = document.createElement('button');
  capsuleEl.className = 'capsule';
  capsuleEl.type = 'button';
  capsuleEl.title = '点击展开 Antigravity 回传箱';

  const statusDotEl = document.createElement('span');
  statusDotEl.className = 'dot';
  const capsuleLabelEl = document.createElement('span');
  capsuleLabelEl.textContent = 'Bridge';
  const capsuleBadgeEl = document.createElement('span');
  capsuleBadgeEl.className = 'pill-badge hidden';

  capsuleEl.appendChild(statusDotEl);
  capsuleEl.appendChild(capsuleLabelEl);
  capsuleEl.appendChild(capsuleBadgeEl);
  shadow.appendChild(capsuleEl);

  document.documentElement.appendChild(host);

  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num < 1024) return `${num} B`;
    if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
    return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  }

  function sendBgMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false, error: '无响应' });
        });
      } catch (err) {
        resolve({ ok: false, error: err.message });
      }
    });
  }

  function setStatus(text, type = 'ok') {
    statusBarEl.textContent = text;
    statusBarEl.className = `status-bar${type === 'err' ? ' err' : type === 'muted' ? ' muted' : ''}`;
    if (toastStatusTimer) clearTimeout(toastStatusTimer);
    if (type !== 'muted') {
      toastStatusTimer = setTimeout(() => {
        statusBarEl.textContent = '点击「复制正文」后回到输入框按 Ctrl+V。';
        statusBarEl.className = 'status-bar muted';
      }, 4000);
    }
  }

  function updateIndicators() {
    statusDotEl.className = `dot${daemonOnline ? ' online' : ''}`;
    capsuleEl.className = `capsule${unreadCount > 0 ? ' has-unread' : ''}`;
    if (unreadCount > 0) {
      const label = unreadCount > 99 ? '99+' : String(unreadCount);
      capsuleBadgeEl.textContent = label;
      capsuleBadgeEl.classList.remove('hidden');
      drawerUnreadPill.textContent = `${label} 未读`;
      drawerUnreadPill.classList.remove('hidden');
    } else {
      capsuleBadgeEl.classList.add('hidden');
      drawerUnreadPill.classList.add('hidden');
    }
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(successMsg, 'ok');
      return true;
    } catch (err) {
      setStatus(`复制失败: ${err.message}`, 'err');
      return false;
    }
  }

  async function getAttachmentData(itemId, attId) {
    const key = `${itemId}:${attId}`;
    if (attachmentCache.has(key)) {
      return attachmentCache.get(key);
    }
    const res = await sendBgMessage({ type: 'GET_OUTBOX_ATTACHMENT_DATA', itemId, attId });
    if (res.ok && res.dataUrl) {
      attachmentCache.set(key, res);
    }
    return res;
  }

  async function dataUrlToPngBlob(dataUrl, mimeType) {
    const resp = await fetch(dataUrl);
    const blob = await resp.blob();
    if (mimeType === 'image/png' || blob.type === 'image/png') {
      return blob;
    }
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    return new Promise((resolve, reject) => {
      canvas.toBlob((pngBlob) => {
        if (!pngBlob) {
          reject(new Error('无法转换为 PNG 图片'));
          return;
        }
        resolve(pngBlob);
      }, 'image/png');
    });
  }

  async function copyImageAttachment(itemId, att) {
    try {
      const res = await getAttachmentData(itemId, att.id);
      if (!res.ok || !res.dataUrl) {
        setStatus(`读取图片失败: ${res.error || '未知错误'}`, 'err');
        return;
      }
      const pngBlob = await dataUrlToPngBlob(res.dataUrl, res.mimeType);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      setStatus(`已复制图片「${att.name}」，在输入框按 Ctrl+V 即可粘贴。`, 'ok');
    } catch (err) {
      setStatus(`复制图片失败: ${err.message}`, 'err');
    }
  }

  function renderToast(item) {
    if (!item || drawerOpen || dismissedToastIds.has(item.id) || !showOverlay) {
      toastEl.classList.add('hidden');
      activeToastItem = null;
      return;
    }
    activeToastItem = item;
    toastEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'toast-header';
    const tag = document.createElement('span');
    tag.className = 'toast-tag';
    tag.textContent = '✨ Antigravity 新成果待回传';
    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'icon-btn';
    dismissBtn.title = '关闭提示';
    dismissBtn.textContent = '×';
    dismissBtn.addEventListener('click', () => {
      dismissedToastIds.add(item.id);
      toastEl.classList.add('hidden');
      activeToastItem = null;
    });
    header.appendChild(tag);
    header.appendChild(dismissBtn);
    toastEl.appendChild(header);

    const title = document.createElement('div');
    title.className = 'toast-title';
    title.textContent = item.title;
    toastEl.appendChild(title);

    const body = document.createElement('div');
    body.className = 'toast-body';
    body.textContent = item.markdown.slice(0, 140);
    toastEl.appendChild(body);

    const row = document.createElement('div');
    row.className = 'btn-row';
    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn primary';
    copyBtn.textContent = '📋 复制正文';
    copyBtn.addEventListener('click', async () => {
      const ok = await copyText(item.markdown, `已复制「${item.title}」正文。`);
      if (ok) {
        copyBtn.textContent = '✓ 已复制';
        setTimeout(() => {
          copyBtn.textContent = '📋 复制正文';
        }, 1500);
      }
    });
    const detailBtn = document.createElement('button');
    detailBtn.className = 'btn compact';
    detailBtn.textContent = '展开详情';
    detailBtn.addEventListener('click', () => {
      setDrawerOpen(true);
    });
    row.appendChild(copyBtn);
    row.appendChild(detailBtn);
    toastEl.appendChild(row);

    toastEl.classList.remove('hidden');
  }

  function renderDrawerItems(items) {
    drawerListEl.innerHTML = '';
    if (!Array.isArray(items) || items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = daemonOnline
        ? '暂无待发给 Gemini 的成果。\n在 Antigravity 说「推送成果给 Gemini」即可直接出现在这里。'
        : '本地桥接服务暂未连接，或尚未配置 X-Bridge-Token。';
      drawerListEl.appendChild(empty);
      return;
    }

    for (const item of items.slice(0, 6)) {
      const card = document.createElement('div');
      card.className = `item${item.read ? '' : ' unread'}`;

      const head = document.createElement('div');
      head.className = 'item-head';
      const title = document.createElement('span');
      title.className = 'item-title';
      title.textContent = `${item.read ? '' : '● '}${item.title}`;
      title.title = item.title;
      const time = document.createElement('span');
      time.className = 'item-time';
      time.textContent = (item.createdAt || '').slice(11, 19);
      head.appendChild(title);
      head.appendChild(time);
      card.appendChild(head);

      const preview = document.createElement('div');
      preview.className = 'item-preview';
      preview.textContent = item.markdown.length > 320 ? `${item.markdown.slice(0, 320)}...` : item.markdown;
      card.appendChild(preview);

      const atts = Array.isArray(item.attachments) ? item.attachments : [];
      if (atts.length > 0) {
        const attList = document.createElement('div');
        attList.className = 'att-list';

        for (const att of atts) {
          const row = document.createElement('div');
          row.className = 'att-row';

          if (att.kind === 'image') {
            const thumb = document.createElement('img');
            thumb.className = 'att-thumb';
            thumb.alt = att.name;
            getAttachmentData(item.id, att.id).then((res) => {
              if (res.ok && res.dataUrl) {
                thumb.src = res.dataUrl;
              } else {
                thumb.alt = '加载失败';
              }
            });
            row.appendChild(thumb);
          }

          const info = document.createElement('div');
          info.className = 'att-info';
          const nameEl = document.createElement('div');
          nameEl.className = 'att-name';
          nameEl.title = att.path || att.name;
          nameEl.textContent = `${att.kind === 'image' ? '🖼 ' : '📄 '}${att.name}`;
          const sizeEl = document.createElement('div');
          sizeEl.className = 'att-size';
          sizeEl.textContent = formatBytes(att.size);
          info.appendChild(nameEl);
          info.appendChild(sizeEl);
          row.appendChild(info);

          if (att.kind === 'image') {
            const copyImgBtn = document.createElement('button');
            copyImgBtn.className = 'btn compact';
            copyImgBtn.textContent = '复制图片';
            copyImgBtn.addEventListener('click', () => copyImageAttachment(item.id, att));
            row.appendChild(copyImgBtn);
          } else {
            const copyFileBtn = document.createElement('button');
            copyFileBtn.className = 'btn compact';
            copyFileBtn.textContent = '复制文件';
            copyFileBtn.addEventListener('click', async () => {
              const res = await sendBgMessage({ type: 'COPY_OUTBOX_FILES', itemId: item.id, attId: att.id });
              if (res.ok) {
                setStatus(`已复制文件「${att.name}」，在输入框按 Ctrl+V。`, 'ok');
              } else {
                setStatus(`复制文件失败: ${res.error}`, 'err');
              }
            });
            row.appendChild(copyFileBtn);
          }

          const revealBtn = document.createElement('button');
          revealBtn.className = 'btn compact';
          revealBtn.textContent = '定位';
          revealBtn.addEventListener('click', async () => {
            const res = await sendBgMessage({ type: 'REVEAL_OUTBOX_FILE', itemId: item.id, attId: att.id });
            if (!res.ok) {
              setStatus(`定位失败: ${res.error}`, 'err');
            }
          });
          row.appendChild(revealBtn);

          attList.appendChild(row);
        }

        if (atts.length > 1) {
          const copyAllBtn = document.createElement('button');
          copyAllBtn.className = 'btn';
          copyAllBtn.textContent = `📎 一键复制全部 ${atts.length} 个附件 (Ctrl+V)`;
          copyAllBtn.addEventListener('click', async () => {
            const res = await sendBgMessage({ type: 'COPY_OUTBOX_FILES', itemId: item.id });
            if (res.ok) {
              setStatus(`已复制全部 ${res.count} 个附件，在输入框按 Ctrl+V。`, 'ok');
            } else {
              setStatus(`批量复制失败: ${res.error}`, 'err');
            }
          });
          attList.appendChild(copyAllBtn);
        }

        card.appendChild(attList);
      }

      const actions = document.createElement('div');
      actions.className = 'btn-row';

      const copyTextBtn = document.createElement('button');
      copyTextBtn.className = 'btn primary';
      copyTextBtn.textContent = '📋 复制正文';
      copyTextBtn.addEventListener('click', () =>
        copyText(item.markdown, `已复制「${item.title}」正文，按 Ctrl+V 粘贴。`)
      );
      actions.appendChild(copyTextBtn);

      const toggleReadBtn = document.createElement('button');
      toggleReadBtn.className = 'btn compact';
      toggleReadBtn.textContent = item.read ? '标未读' : '✔ 已读';
      toggleReadBtn.addEventListener('click', async () => {
        const res = await sendBgMessage({ type: 'MARK_OUTBOX_READ', itemId: item.id, read: !item.read });
        if (res.ok) {
          await refreshOutboxList();
        } else {
          setStatus(`操作失败: ${res.error}`, 'err');
        }
      });
      actions.appendChild(toggleReadBtn);

      const delBtn = document.createElement('button');
      delBtn.className = 'btn compact danger';
      delBtn.textContent = '🗑 删除';
      delBtn.addEventListener('click', async () => {
        const res = await sendBgMessage({ type: 'DELETE_OUTBOX_ITEM', itemId: item.id });
        if (res.ok) {
          setStatus('已删除回传条目。', 'ok');
          await refreshOutboxList();
        } else {
          setStatus(`删除失败: ${res.error}`, 'err');
        }
      });
      actions.appendChild(delBtn);

      card.appendChild(actions);
      drawerListEl.appendChild(card);
    }
  }

  async function refreshOutboxList() {
    const res = await sendBgMessage({ type: 'GET_OUTBOX' });
    if (!res.ok) {
      daemonOnline = false;
      updateIndicators();
      drawerListEl.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = `无法读取回传箱: ${res.error || '未知错误'}`;
      drawerListEl.appendChild(empty);
      return;
    }
    daemonOnline = true;
    unreadCount = Number(res.unreadCount || 0);
    cachedItems = Array.isArray(res.items) ? res.items : [];
    updateIndicators();
    renderDrawerItems(cachedItems);
  }

  async function setDrawerOpen(open) {
    drawerOpen = open;
    if (drawerOpen) {
      toastEl.classList.add('hidden');
      activeToastItem = null;
      drawerEl.classList.remove('hidden');
      await refreshOutboxList();
    } else {
      drawerEl.classList.add('hidden');
    }
  }

  async function pollHealthAndNotify() {
    if (!showOverlay || document.visibilityState !== 'visible') return;
    const res = await sendBgMessage({ type: 'REFRESH_OUTBOX_BADGE' });
    if (!res.ok) {
      daemonOnline = false;
      updateIndicators();
      return;
    }
    daemonOnline = true;
    const nextUnread = Number(res.unreadCount || 0);
    const changed = nextUnread !== unreadCount;
    unreadCount = nextUnread;
    updateIndicators();

    if (drawerOpen) {
      if (changed) {
        await refreshOutboxList();
      }
      return;
    }

    if (nextUnread > 0) {
      const outboxRes = await sendBgMessage({ type: 'GET_OUTBOX', unreadOnly: true });
      if (outboxRes.ok && Array.isArray(outboxRes.items) && outboxRes.items.length > 0) {
        const newest = outboxRes.items[0];
        if (!seenUnreadIds.has(newest.id) && !dismissedToastIds.has(newest.id)) {
          seenUnreadIds.add(newest.id);
          renderToast(newest);
        } else if (activeToastItem && !outboxRes.items.some((x) => x.id === activeToastItem.id)) {
          toastEl.classList.add('hidden');
          activeToastItem = null;
        }
      }
    } else if (activeToastItem) {
      toastEl.classList.add('hidden');
      activeToastItem = null;
    }
  }

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    if (!showOverlay) return;
    pollTimer = setInterval(pollHealthAndNotify, POLL_INTERVAL_MS);
  }

  function applyVisibility() {
    if (showOverlay) {
      host.classList.remove('hidden');
      host.style.display = 'flex';
      startPolling();
      pollHealthAndNotify();
    } else {
      host.style.display = 'none';
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }
  }

  capsuleEl.addEventListener('click', () => {
    setDrawerOpen(!drawerOpen);
  });

  closeBtn.addEventListener('click', () => {
    setDrawerOpen(false);
  });

  refreshBtn.addEventListener('click', async () => {
    await refreshOutboxList();
    setStatus('回传箱已刷新。', 'ok');
  });

  syncBtn.addEventListener('click', () => {
    setStatus('正在同步当前对话...', 'muted');
    window.dispatchEvent(new CustomEvent('gemini-bridge-force-sync'));
  });

  window.addEventListener('gemini-bridge-sync-result', (event) => {
    const res = event?.detail;
    if (res?.ok) {
      setStatus(`同步成功：${res.title || res.sessionId || '当前对话'} (${res.turnCount ?? 0} 轮)`, 'ok');
    } else {
      setStatus(`同步失败：${res?.error || '未知错误'}`, 'err');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      pollHealthAndNotify();
    }
  });

  window.addEventListener('focus', () => {
    pollHealthAndNotify();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && Object.prototype.hasOwnProperty.call(changes, 'showOverlay')) {
      showOverlay = changes.showOverlay.newValue !== false;
      applyVisibility();
    }
  });

  chrome.storage.local.get(['showOverlay'], (data) => {
    showOverlay = data?.showOverlay !== undefined ? Boolean(data.showOverlay) : true;
    applyVisibility();
  });
})();
