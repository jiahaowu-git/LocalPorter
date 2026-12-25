/* LocalPorter 前端：零依赖，原生 JS */
(function () {
  'use strict';

  // -------------------------------------------------------------------------
  // 图标（可信常量）
  // -------------------------------------------------------------------------
  var ICONS = {
    users: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19"/><circle cx="10" cy="8" r="3.2"/><path d="M20 19v-1.4a3.4 3.4 0 0 0-2.6-3.3"/><path d="M15.5 5.2a3.2 3.2 0 0 1 0 5.6"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    download: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m6.5 10.5 5.5 5.5 5.5-5.5"/><path d="M5 20h14"/></svg>',
    x: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    copy: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>',
    globe: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.7 3.9 5.7 3.9 9s-1.3 6.3-3.9 9c-2.6-2.7-3.9-5.7-3.9-9S9.4 5.7 12 3Z"/></svg>'
  };

  // -------------------------------------------------------------------------
  // 基础工具
  // -------------------------------------------------------------------------
  function $(sel) { return document.querySelector(sel); }

  function h(tag, props) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'html') node.innerHTML = v;
        else if (k === 'style') Object.assign(node.style, v);
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, v === true ? '' : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) addChild(node, arguments[i]);
    return node;
  }

  function addChild(node, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { addChild(node, x); }); return; }
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }

  function readStorage(store, key) {
    try { return store.getItem(key); } catch (e) { return null; }
  }
  function writeStorage(store, key, val) {
    try { store.setItem(key, val); } catch (e) { /* 隐私模式下忽略 */ }
  }
  function removeStorage(store, key) {
    try { store.removeItem(key); } catch (e) { /* 忽略 */ }
  }

  function randomHex(bytes) {
    var arr = new Uint8Array(bytes);
    if (globalThis.crypto && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(arr);
    else for (var i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    return Array.from(arr, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
  }

  function uaFallbackName() {
    var ua = navigator.userAgent || '';
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua)) return 'iPad';
    if (/Android/.test(ua)) return 'Android 手机';
    if (/Macintosh/.test(ua)) return 'Mac';
    if (/Windows/.test(ua)) return 'Windows 电脑';
    if (/Linux/.test(ua)) return 'Linux 电脑';
    return '访客';
  }

  // 浏览器不允许网页读取系统计算机名：
  // 主机与局域网设备由服务端补充真实系统名称；这里只给出平台默认名（Android Chrome 尝试读取机型）。
  function detectClientAutoName() {
    return new Promise(function (resolve) {
      var base = uaFallbackName();
      try {
        if (/Android/.test(navigator.userAgent || '') && navigator.userAgentData && typeof navigator.userAgentData.getHighEntropyValues === 'function') {
          var done = false;
          var finish = function (n) { if (!done) { done = true; resolve(n || base); } };
          setTimeout(function () { finish(base); }, 500);
          navigator.userAgentData.getHighEntropyValues(['model']).then(function (d) {
            var model = d && d.model ? String(d.model).replace(/\s+/g, ' ').trim().slice(0, 16) : '';
            finish(model ? (model + ' · Android').slice(0, 24) : base);
          }).catch(function () { finish(base); });
          return;
        }
      } catch (e) { /* 使用平台默认名 */ }
      resolve(base);
    });
  }

  function fmtSize(bytes) {
    if (!isFinite(bytes)) return '-';
    if (bytes < 1024) return bytes + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var v = bytes / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + ' ' + units[i];
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function fmtTime(ts) {
    var d = new Date(ts), now = new Date();
    var hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return '今天 ' + hm;
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + hm;
  }

  var EXT_GROUPS = [
    ['doc', ['PDF', 'DOC', 'DOCX', 'XLS', 'XLSX', 'PPT', 'PPTX', 'TXT', 'MD', 'CSV', 'RTF', 'EPUB']],
    ['img', ['PNG', 'JPG', 'JPEG', 'GIF', 'WEBP', 'SVG', 'BMP', 'HEIC', 'HEIF', 'PSD', 'AI', 'FIG', 'RAW', 'TIFF', 'ICO']],
    ['archive', ['ZIP', 'RAR', '7Z', 'TAR', 'GZ', 'BZ2', 'XZ', 'ISO', 'DMG']],
    ['media', ['MP4', 'MOV', 'MKV', 'AVI', 'WMV', 'FLV', 'WEBM', 'MP3', 'WAV', 'FLAC', 'AAC', 'M4A', 'OGG', 'M4V']],
    ['code', ['JS', 'TS', 'JSX', 'TSX', 'PY', 'HTML', 'CSS', 'JSON', 'XML', 'YAML', 'YML', 'SH', 'BAT', 'JAVA', 'C', 'CPP', 'GO', 'RS', 'SQL', 'LOG', 'TOML', 'INI']]
  ];

  function extInfo(name) {
    var base = name.indexOf('.') >= 0 ? name.slice(name.lastIndexOf('.') + 1) : '';
    var ext = /^[A-Za-z0-9]{1,5}$/.test(base) ? base.toUpperCase() : '';
    if (!ext) return { label: 'FILE', cls: 'other' };
    for (var i = 0; i < EXT_GROUPS.length; i++) {
      if (EXT_GROUPS[i][1].indexOf(ext) >= 0) return { label: ext, cls: EXT_GROUPS[i][0] };
    }
    return { label: ext, cls: 'other' };
  }

  var AVATAR_COLORS = ['#F5B93B', '#8FC7F2', '#9FE0C0', '#F7B7C8', '#C9B8F5', '#FFB38A'];
  function colorFor(id) {
    var hash = 0;
    for (var i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
    return AVATAR_COLORS[hash % AVATAR_COLORS.length];
  }
  function initialOf(name) {
    var chars = Array.from(String(name || '?').trim());
    return (chars[0] || '?').toUpperCase();
  }
  function avatarEl(id, name, cls) {
    var el = h('span', { class: cls || 'avatar', text: initialOf(name), 'aria-hidden': 'true' });
    el.style.background = colorFor(id);
    return el;
  }

  // -------------------------------------------------------------------------
  // 状态与元素引用
  // -------------------------------------------------------------------------
  var ID_KEY = 'localporter.id';
  var NAME_KEY = 'localporter.name';
  var HINT_KEY = 'localporter.nameHint';

  var clientId = readStorage(sessionStorage, ID_KEY);
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(clientId || '')) {
    clientId = randomHex(16);
    writeStorage(sessionStorage, ID_KEY, clientId);
  }
  // 只有用户手动设置过的名称才保存在 localStorage；否则自动识别
  var customName = (readStorage(localStorage, NAME_KEY) || '').replace(/\s+/g, ' ').trim().slice(0, 24) || null;
  var myName = customName || uaFallbackName();

  var state = {
    clients: [],
    files: [],
    targetId: '',
    transfers: [],
    transferSeq: 0,
    activeUploads: 0,
    connected: false,
    conn: 'connecting',
    info: null,
    stopped: false,
    freshIds: new Set(),
    isHost: false,
    tunnel: { status: 'off', provider: null, url: null, error: null },
    tunnelProviders: ['cloudflared', 'ssh'],
    tunnelBusy: false
  };

  var dom = {
    offline: $('#offline-banner'), offlineText: $('#offline-text'),
    conn: $('#conn'), connText: $('#conn-text'),
    peers: $('#peers'), meBtn: $('#me-btn'), meAvatar: $('#me-avatar'), meName: $('#me-name'),
    share: $('#share'), shareUrl: $('#share-url'), shareHint: $('#share-hint'),
    copyUrl: $('#copy-url'), shareExtra: $('#share-extra'),
    targets: $('#targets'), targetHint: $('#target-hint'),
    dropzone: $('#dropzone'), fileInput: $('#file-input'),
    uploads: $('#uploads'), uploadsCount: $('#uploads-count'), uploadsList: $('#uploads-list'),
    fileList: $('#file-list'), filesEmpty: $('#files-empty'), filesCount: $('#files-count'),
    footerNote: $('#footer-note'), stopBtn: $('#stop-btn'), tunnel: $('#tunnel'),
    toasts: $('#toasts'),
    nameDialog: $('#name-dialog'), nameForm: $('#name-form'), nameInput: $('#name-input'), nameCancel: $('#name-cancel'), nameReset: $('#name-reset'),
    confirmDialog: $('#confirm-dialog'), confirmTitle: $('#confirm-title'), confirmTarget: $('#confirm-target'), confirmFiles: $('#confirm-files'),
    confirmTotal: $('#confirm-total'), confirmSend: $('#confirm-send'), confirmCancel: $('#confirm-cancel')
  };

  // -------------------------------------------------------------------------
  // 轻提示
  // -------------------------------------------------------------------------
  function toast(title, desc) {
    var node = h('div', { class: 'toast', role: 'status' },
      h('span', { class: 'toast-dot', 'aria-hidden': 'true' }),
      h('div', { class: 'toast-body' },
        h('div', { class: 'toast-title', text: title }),
        desc ? h('div', { class: 'toast-desc', text: desc }) : null
      )
    );
    dom.toasts.append(node);
    while (dom.toasts.children.length > 4) dom.toasts.firstElementChild.remove();
    setTimeout(function () {
      node.classList.add('out');
      setTimeout(function () { node.remove(); }, 240);
    }, 4200);
  }

  // -------------------------------------------------------------------------
  // 渲染：自身 / 连接状态 / 在线设备 / 发送对象
  // -------------------------------------------------------------------------
  function renderMe() {
    dom.meName.textContent = myName;
    dom.meAvatar.textContent = initialOf(myName);
    dom.meAvatar.style.background = colorFor(clientId);
    dom.meBtn.title = '我的设备名称：' + myName + '（点击修改）';
  }

  function setConn(kind) {
    state.conn = kind;
    dom.conn.dataset.state = kind;
    dom.connText.textContent = kind === 'online' ? '已连接' : kind === 'connecting' ? '连接中…' : '已断开';
    if (kind === 'offline') {
      dom.offline.hidden = false;
      dom.offlineText.textContent = state.stopped
        ? '服务已停止，暂存文件已清空，可以关闭此页面了'
        : '无法连接到服务（服务端可能已关闭），正在等待恢复…';
    } else {
      dom.offline.hidden = true;
    }
  }

  function otherClients() {
    return state.clients.filter(function (c) { return c.id !== clientId; });
  }

  function renderPeers() {
    var others = otherClients();
    dom.peers.replaceChildren();
    if (!others.length) {
      dom.peers.append(h('span', { class: 'peer-empty', text: '暂无其他设备在线' }));
      return;
    }
    others.slice(0, 6).forEach(function (c) {
      dom.peers.append(
        h('span', { class: 'peer-pill', title: c.name + ' 在线' },
          avatarEl(c.id, c.name),
          h('span', { class: 'peer-name', text: c.name })
        )
      );
    });
    if (others.length > 6) dom.peers.append(h('span', { class: 'peer-empty', text: '+' + (others.length - 6) }));
  }

  function renderTargets() {
    var others = otherClients();
    if (state.targetId && !others.some(function (c) { return c.id === state.targetId; })) state.targetId = '';
    dom.targets.replaceChildren();

    function makePill(id, label, avatarNode) {
      var checked = (state.targetId || '') === id;
      return h('button', {
        type: 'button', class: 'target-pill', role: 'radio',
        'aria-checked': checked ? 'true' : 'false',
        title: label,
        onclick: function () {
          if (state.targetId !== id) { state.targetId = id; renderTargets(); }
        }
      }, avatarNode, h('span', { class: 't-name', text: label }));
    }

    var allAvatar = h('span', { class: 't-avatar', style: { background: 'var(--accent)' }, html: ICONS.users });
    dom.targets.append(makePill('', '所有人', allAvatar));
    others.forEach(function (c) {
      dom.targets.append(makePill(c.id, c.name, avatarEl(c.id, c.name, 't-avatar')));
    });

    var target = others.filter(function (c) { return c.id === state.targetId; })[0];
    if (target) dom.targetHint.textContent = '仅 ' + target.name + ' 能看到并保存';
    else if (others.length) dom.targetHint.textContent = '在线设备（' + others.length + ' 台）都能看到并保存';
    else dom.targetHint.textContent = '暂时没有其他设备在线，文件会先放进列表，等对方加入后就能看到';
  }

  function renderPresence() {
    renderPeers();
    renderTargets();
  }

  // -------------------------------------------------------------------------
  // 渲染：文件列表
  // -------------------------------------------------------------------------
  function chipNode(text) {
    return h('span', { class: 'saved-chip' },
      h('span', { class: 'chip-icon', html: ICONS.check }),
      document.createTextNode(text)
    );
  }

  function buildFileCard(f) {
    var mine = f.senderId === clientId;
    var targetedToMe = f.targetId === clientId;
    var ext = extInfo(f.name);
    var savedBy = (f.savedBy || []).filter(function (s) { return s.clientId !== f.senderId; });
    var iSaved = savedBy.some(function (s) { return s.clientId === clientId; });

    var card = h('li', { class: 'file-card' + (targetedToMe && !mine ? ' is-incoming' : ''), dataset: { id: f.id } });
    var tile = h('div', { class: 'ext ' + ext.cls, 'aria-hidden': 'true', text: ext.label });

    var nameRow = h('div', { class: 'file-name-row' },
      h('span', { class: 'file-name', title: f.name, text: f.name }),
      (targetedToMe && !mine) ? h('span', { class: 'badge-incoming', text: '发给我' }) : null
    );

    var targetText = f.targetId ? (targetedToMe ? '我' : (f.targetName || '指定设备')) : '所有人';
    var metaText = fmtSize(f.size) + ' · ' + (mine ? '我' : f.senderName) + ' → ' + targetText + ' · ' + fmtTime(f.createdAt);
    var meta = h('p', { class: 'file-meta', title: metaText, text: metaText });

    var status = h('div', { class: 'file-status' });
    if (mine) {
      if (savedBy.length) {
        savedBy.forEach(function (s) { status.append(chipNode(s.name + ' 已保存')); });
      } else {
        status.append(h('span', { class: 'waiting-chip', text: '等待对方保存' }));
      }
    } else if (iSaved) {
      status.append(chipNode('你已保存'));
    }

    var main = h('div', { class: 'file-main' }, nameRow, meta, status.childNodes.length ? status : null);

    var actions = h('div', { class: 'file-actions' });
    if (mine) {
      var wd = h('button', { type: 'button', class: 'btn-withdraw', text: '撤回', title: '从列表中移除该文件' });
      wd.addEventListener('click', function () { withdrawFile(f, wd); });
      actions.append(wd);
    } else {
      var href = '/api/files/' + encodeURIComponent(f.id) + '/download?client=' + encodeURIComponent(clientId);
      var save = h('a', {
        class: 'btn btn-ink btn-save', href: href, download: f.name,
        'aria-label': (iSaved ? '再次保存 ' : '保存 ') + f.name
      }, h('span', { class: 'btn-icon', html: ICONS.download }), iSaved ? '再次保存' : '保存');
      actions.append(save);
    }

    card.append(tile, main, actions);
    return card;
  }

  function renderFiles() {
    var list = state.files.slice().sort(function (a, b) { return b.createdAt - a.createdAt; });
    dom.filesCount.textContent = String(list.length);
    dom.fileList.replaceChildren();
    var fresh = state.freshIds;
    state.freshIds = new Set();
    if (!list.length) {
      dom.filesEmpty.hidden = false;
      return;
    }
    dom.filesEmpty.hidden = true;
    list.forEach(function (f) {
      var card = buildFileCard(f);
      if (fresh.has(f.id)) card.classList.add('is-new');
      dom.fileList.append(card);
    });
  }

  // -------------------------------------------------------------------------
  // 事件流（SSE）
  // -------------------------------------------------------------------------
  var es = null;
  var probeTimer = null;

  function connect() {
    if (es) { try { es.close(); } catch (e) {} es = null; }
    setConn('connecting');
    var source = new EventSource('/api/events?clientId=' + encodeURIComponent(clientId) + '&name=' + encodeURIComponent(myName) + '&auto=' + (customName ? '0' : '1'));
    es = source;

    source.addEventListener('welcome', function (e) {
      if (es !== source) return;
      var d; try { d = JSON.parse(e.data); } catch (err) { return; }
      state.connected = true;
      state.clients = Array.isArray(d.clients) ? d.clients : [];
      state.files = Array.isArray(d.files) ? d.files : [];
      state.freshIds = new Set();
      if (d.you && d.you.name && d.you.name !== myName) { myName = d.you.name; renderMe(); }
      if (d.tunnel) state.tunnel = d.tunnel;
      setConn('online');
      renderPresence();
      renderFiles();
      renderTunnel();
      loadInfo();
    });

    source.addEventListener('name', function (e) {
      if (es !== source) return;
      var d; try { d = JSON.parse(e.data); } catch (err) { return; }
      if (d && d.name && d.name !== myName) { myName = d.name; renderMe(); }
    });

    source.addEventListener('presence', function (e) {
      if (es !== source) return;
      var d; try { d = JSON.parse(e.data); } catch (err) { return; }
      state.clients = Array.isArray(d.clients) ? d.clients : [];
      renderPresence();
    });

    source.addEventListener('file-added', function (e) {
      if (es !== source) return;
      var f; try { f = JSON.parse(e.data); } catch (err) { return; }
      if (!state.files.some(function (x) { return x.id === f.id; })) state.files.unshift(f);
      state.freshIds.add(f.id);
      renderFiles();
      if (f.senderId !== clientId) {
        var title = f.targetId === clientId ? f.senderName + ' 发给你一个文件' : f.senderName + ' 发来了文件';
        toast(title, f.name + ' · ' + fmtSize(f.size));
      }
    });

    source.addEventListener('file-updated', function (e) {
      if (es !== source) return;
      var f; try { f = JSON.parse(e.data); } catch (err) { return; }
      var idx = -1;
      for (var i = 0; i < state.files.length; i++) if (state.files[i].id === f.id) { idx = i; break; }
      if (idx >= 0) {
        var prev = state.files[idx];
        state.files[idx] = f;
        if (f.senderId === clientId) {
          var before = {};
          (prev.savedBy || []).forEach(function (s) { before[s.clientId] = true; });
          (f.savedBy || []).forEach(function (s) {
            if (!before[s.clientId]) toast(s.name + ' 已保存文件', f.name);
          });
        }
      } else {
        state.files.unshift(f);
      }
      renderFiles();
    });

    source.addEventListener('replaced', function () {
      if (es !== source) return;
      // 同一设备标识在别处上线（例如复制了标签页）：自动换成新身份继续使用，避免两个页面互相挤掉
      try { source.close(); } catch (err) {}
      if (es === source) es = null;
      clientId = randomHex(16);
      writeStorage(sessionStorage, ID_KEY, clientId);
      renderMe();
      connect();
      toast('已作为新设备重新连接', '检测到同一标识在其他页面使用');
    });

    source.addEventListener('tunnel', function (e) {
      if (es !== source) return;
      var d; try { d = JSON.parse(e.data); } catch (err) { return; }
      state.tunnel = d || { status: 'off', provider: null, url: null, error: null };
      renderTunnel();
    });

    source.addEventListener('file-removed', function (e) {
      if (es !== source) return;
      var d; try { d = JSON.parse(e.data); } catch (err) { return; }
      var before = state.files.length;
      state.files = state.files.filter(function (x) { return x.id !== d.id; });
      if (state.files.length !== before) renderFiles();
    });

    source.onerror = function () {
      if (es !== source) return;
      state.connected = false;
      if (state.stopped) return;
      if (state.conn === 'online') setConn('connecting');
      scheduleProbe();
    };
  }

  function scheduleProbe() {
    clearTimeout(probeTimer);
    probeTimer = setTimeout(function () {
      if (state.stopped || !es) return;
      fetch('/api/info', { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('bad');
      }).catch(function () {
        if (!state.connected && !state.stopped) setConn('offline');
      });
    }, 700);
  }

  // -------------------------------------------------------------------------
  // 上传队列
  // -------------------------------------------------------------------------
  var MAX_PARALLEL = 2;

  function enqueueFiles(fileList, forcedTargetId) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var targetId = forcedTargetId !== undefined ? forcedTargetId : state.targetId;
    targetId = targetId || '';
    var targetName = '所有人';
    if (targetId) {
      var tclient = state.clients.filter(function (c) { return c.id === targetId; })[0];
      targetName = tclient ? tclient.name : '指定设备';
    }
    files.forEach(function (file) {
      var t = {
        key: ++state.transferSeq, file: file, targetId: targetId, targetName: targetName,
        loaded: 0, total: file.size || 0, status: 'queued', error: '', xhr: null, nodes: null
      };
      state.transfers.push(t);
      createTransferRow(t);
    });
    renderUploadsMeta();
    pumpUploads();
  }

  function createTransferRow(t) {
    var fillEl = h('div', { class: 'upload-fill' });
    var trackEl = h('div', { class: 'upload-track', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, fillEl);
    var pctEl = h('span', { class: 'upload-pct', text: '排队中' });
    var actionsEl = h('div', { class: 'upload-actions' });
    var errorEl = h('div', { class: 'upload-error', hidden: true });
    var row = h('li', { class: 'upload-row', dataset: { status: 'queued' } },
      h('div', { class: 'upload-main' },
        h('div', { class: 'upload-name', title: t.file.name, text: t.file.name }),
        h('div', { class: 'upload-meta' },
          h('span', { class: 'upload-target', text: '→ ' + t.targetName }),
          pctEl
        )
      ),
      actionsEl, trackEl, errorEl
    );
    var cancelBtn = h('button', {
      type: 'button', class: 'icon-btn', title: '取消发送', 'aria-label': '取消发送 ' + t.file.name, html: ICONS.x
    });
    cancelBtn.addEventListener('click', function () { cancelTransfer(t); });
    actionsEl.append(cancelBtn);
    t.nodes = { row: row, fillEl: fillEl, trackEl: trackEl, pctEl: pctEl, actionsEl: actionsEl, errorEl: errorEl, cancelBtn: cancelBtn };
    dom.uploadsList.prepend(row);
  }

  function updateTransferRow(t) {
    var n = t.nodes; if (!n) return;
    n.row.dataset.status = t.status;
    var total = t.total || t.file.size || 0;
    var pct = total ? Math.min(100, Math.round((t.loaded / total) * 100)) : (t.status === 'done' ? 100 : 0);
    if (t.status === 'done') pct = 100;
    n.fillEl.style.width = pct + '%';
    n.trackEl.setAttribute('aria-valuenow', String(pct));
    n.pctEl.classList.remove('is-error', 'is-ok');
    if (t.status === 'queued') {
      n.pctEl.textContent = '排队中';
    } else if (t.status === 'uploading') {
      n.pctEl.textContent = pct + '%';
    } else if (t.status === 'done') {
      n.pctEl.textContent = '已完成 ✓';
      n.pctEl.classList.add('is-ok');
      if (n.cancelBtn && n.cancelBtn.parentNode) n.cancelBtn.remove();
    } else if (t.status === 'error') {
      n.pctEl.textContent = '失败';
      n.pctEl.classList.add('is-error');
      n.errorEl.hidden = false;
      n.errorEl.textContent = t.error || '发送失败';
      var retryBtn = h('button', { type: 'button', class: 'mini-btn', text: '重试' });
      retryBtn.addEventListener('click', function () { retryTransfer(t); });
      var rmBtn = h('button', { type: 'button', class: 'icon-btn', title: '移除', 'aria-label': '移除失败任务', html: ICONS.x });
      rmBtn.addEventListener('click', function () { removeTransfer(t); });
      n.actionsEl.replaceChildren(retryBtn, rmBtn);
    }
  }

  function renderUploadsMeta() {
    dom.uploads.hidden = state.transfers.length === 0;
    var active = state.transfers.filter(function (t) { return t.status === 'queued' || t.status === 'uploading'; }).length;
    dom.uploadsCount.textContent = active > 0 ? active + ' 个进行中' : '';
  }

  function removeTransfer(t) {
    var i = state.transfers.indexOf(t);
    if (i >= 0) state.transfers.splice(i, 1);
    if (t.nodes && t.nodes.row && t.nodes.row.parentNode) t.nodes.row.remove();
    renderUploadsMeta();
  }

  function pumpUploads() {
    while (state.activeUploads < MAX_PARALLEL) {
      var next = null;
      for (var i = 0; i < state.transfers.length; i++) {
        if (state.transfers[i].status === 'queued') { next = state.transfers[i]; break; }
      }
      if (!next) break;
      startUpload(next);
    }
  }

  function startUpload(t) {
    state.activeUploads++;
    t.status = 'uploading';
    updateTransferRow(t);

    var xhr = new XMLHttpRequest();
    t.xhr = xhr;
    var settled = false;
    function finish() {
      if (settled) return;
      settled = true;
      state.activeUploads = Math.max(0, state.activeUploads - 1);
      pumpUploads();
      renderUploadsMeta();
    }

    var params = new URLSearchParams();
    params.set('name', t.file.name);
    if (t.targetId) params.set('target', t.targetId);
    xhr.open('POST', '/api/files?' + params.toString(), true);
    xhr.setRequestHeader('x-client-id', clientId);

    xhr.upload.onprogress = function (e) {
      if (t.status !== 'uploading') return;
      if (e.lengthComputable) { t.loaded = e.loaded; t.total = e.total; }
      updateTransferRow(t);
    };
    xhr.onload = function () {
      if (t.status !== 'uploading') { finish(); return; }
      if (xhr.status === 201) {
        t.loaded = t.total || t.file.size || 0;
        t.status = 'done';
        updateTransferRow(t);
        finish();
        setTimeout(function () { removeTransfer(t); }, 1000);
      } else {
        var msg = '发送失败（' + xhr.status + '）';
        try { var d = JSON.parse(xhr.responseText); if (d && d.error) msg = d.error; } catch (err) {}
        t.status = 'error';
        t.error = msg;
        updateTransferRow(t);
        finish();
      }
    };
    xhr.onerror = function () {
      if (t.status === 'uploading') {
        t.status = 'error';
        t.error = '网络中断，发送失败';
        updateTransferRow(t);
      }
      finish();
    };
    xhr.onabort = function () { finish(); };
    xhr.ontimeout = function () {
      if (t.status === 'uploading') {
        t.status = 'error';
        t.error = '发送超时';
        updateTransferRow(t);
      }
      finish();
    };

    try {
      xhr.send(t.file);
    } catch (err) {
      t.status = 'error';
      t.error = '无法读取该文件：' + (err && err.message ? err.message : '未知错误');
      updateTransferRow(t);
      finish();
    }
  }

  function cancelTransfer(t) {
    if (t.status === 'queued') {
      removeTransfer(t);
      return;
    }
    if (t.status === 'uploading') {
      t.status = 'canceled';
      try { if (t.xhr) t.xhr.abort(); } catch (e) {}
      removeTransfer(t);
    }
  }

  function retryTransfer(t) {
    // 重试同样走发送前确认，避免误发（沿用该任务原来的发送对象）
    var file = t.file, targetId = t.targetId;
    removeTransfer(t);
    requestSend([file], targetId);
  }

  // -------------------------------------------------------------------------
  // 发送前确认 & Ctrl+V 粘贴上传
  // 所有上传入口（选择文件、拖拽、粘贴）都先进入确认弹窗，确认后才真正开始上传
  // -------------------------------------------------------------------------
  var pendingSend = null; // { files: [], targetId: '' }

  function targetSummary(targetId) {
    if (!targetId) return { text: '所有人（在线设备都能看到并保存）', all: true };
    var t = state.clients.filter(function (c) { return c.id === targetId; })[0];
    return { text: (t ? t.name : '指定设备') + '（仅对方可见）', all: false };
  }

  function renderConfirm() {
    if (!pendingSend) return;
    var files = pendingSend.files;
    var target = targetSummary(pendingSend.targetId);
    dom.confirmTitle.textContent = files.length === 1 ? '确认发送这个文件？' : '确认发送这 ' + files.length + ' 个文件？';
    dom.confirmTarget.textContent = '发送给：' + target.text;
    dom.confirmTarget.classList.toggle('is-all', target.all);
    dom.confirmFiles.replaceChildren();
    var total = 0;
    files.forEach(function (f) {
      total += f.size || 0;
      var ext = extInfo(f.name);
      dom.confirmFiles.append(h('li', { class: 'confirm-file' },
        h('div', { class: 'ext ' + ext.cls, 'aria-hidden': 'true', text: ext.label }),
        h('div', { class: 'confirm-file-main' },
          h('div', { class: 'confirm-file-name', title: f.name, text: f.name }),
          h('div', { class: 'confirm-file-size', text: fmtSize(f.size || 0) })
        )
      ));
    });
    dom.confirmTotal.textContent = '共 ' + files.length + ' 个文件，合计 ' + fmtSize(total);
  }

  function requestSend(fileList, forcedTargetId) {
    if (state.stopped) return;
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    if (pendingSend && dom.confirmDialog.open) {
      // 确认框已打开时又拖入 / 粘贴了文件：追加到本次待确认列表
      pendingSend.files.push.apply(pendingSend.files, files);
    } else {
      pendingSend = { files: files.slice(), targetId: forcedTargetId !== undefined ? (forcedTargetId || '') : (state.targetId || '') };
    }
    renderConfirm();
    if (!dom.confirmDialog.open) {
      dom.confirmDialog.showModal();
      // 默认焦点放在“取消”上，避免顺手按回车把文件发出去
      setTimeout(function () { dom.confirmCancel.focus(); }, 30);
    }
  }

  function closeConfirm() {
    if (dom.confirmDialog.open) dom.confirmDialog.close();
    pendingSend = null;
  }

  function confirmSend() {
    if (!pendingSend) return;
    var batch = pendingSend;
    if (batch.targetId && !state.clients.some(function (c) { return c.id === batch.targetId; })) {
      pendingSend = null;
      dom.confirmDialog.close();
      toast('发送已取消', '所选设备已离线，请重新选择发送对象');
      renderTargets();
      return;
    }
    pendingSend = null;
    dom.confirmDialog.close();
    enqueueFiles(batch.files, batch.targetId);
  }

  function isEditableTarget(el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
  }

  function clipboardImageName(type, index, multi) {
    var d = new Date();
    var stamp = d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
    var subtype = String(type || '').split('/')[1] || 'png';
    var ext = subtype === 'jpeg' ? 'jpg' : (subtype.replace(/[^a-z0-9]/gi, '') || 'png');
    return '剪贴板图片 ' + stamp + (multi ? '-' + (index + 1) : '') + '.' + ext;
  }

  // 从剪贴板事件里取出文件；截图类图片默认名为 image.png，改成带时间的易读名称
  function filesFromClipboard(cd) {
    if (!cd) return [];
    var raw = [];
    if (cd.files && cd.files.length) {
      for (var i = 0; i < cd.files.length; i++) raw.push(cd.files[i]);
    } else if (cd.items && cd.items.length) {
      for (var j = 0; j < cd.items.length; j++) {
        var it = cd.items[j];
        if (it.kind === 'file') {
          var f = null;
          try { f = it.getAsFile(); } catch (err) {}
          if (f) raw.push(f);
        }
      }
    }
    if (!raw.length) return [];
    return raw.map(function (f, idx) {
      var generic = !f.name || /^image\.(png|jpe?g|gif|webp|bmp)$/i.test(f.name);
      if (generic && /^image\//i.test(f.type || '')) {
        try {
          return new File([f], clipboardImageName(f.type, idx, raw.length > 1), { type: f.type, lastModified: f.lastModified || Date.now() });
        } catch (err) { return f; }
      }
      return f;
    });
  }

  dom.confirmSend.addEventListener('click', confirmSend);
  dom.confirmCancel.addEventListener('click', closeConfirm);
  dom.confirmDialog.addEventListener('close', function () { pendingSend = null; });
  dom.confirmDialog.addEventListener('click', function (e) { if (e.target === dom.confirmDialog) closeConfirm(); });
  dom.confirmDialog.addEventListener('cancel', function () { pendingSend = null; });

  document.addEventListener('paste', function (e) {
    if (state.stopped) return;
    if (dom.nameDialog.open || dom.confirmDialog.open) return;
    // 正在输入框里粘贴文字时不拦截
    if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
    var files = filesFromClipboard(e.clipboardData);
    if (!files.length) return; // 普通文字粘贴不处理
    e.preventDefault();
    requestSend(files);
  });

  // -------------------------------------------------------------------------
  // 撤回
  // -------------------------------------------------------------------------
  function withdrawFile(f, btn) {
    if (btn) { btn.disabled = true; btn.textContent = '撤回中…'; }
    fetch('/api/files/' + encodeURIComponent(f.id), {
      method: 'DELETE', headers: { 'x-client-id': clientId }
    }).then(function (r) {
      if (r.ok) return null;
      return r.json().catch(function () { return {}; }).then(function (d) { throw new Error((d && d.error) || '撤回失败'); });
    }).then(function () {
      state.files = state.files.filter(function (x) { return x.id !== f.id; });
      renderFiles();
      toast('已撤回文件', f.name);
    }).catch(function (err) {
      toast('撤回失败', err && err.message ? err.message : String(err));
      renderFiles();
    });
  }

  // -------------------------------------------------------------------------
  // 拖拽与选择文件
  // -------------------------------------------------------------------------
  dom.dropzone.addEventListener('click', function () { dom.fileInput.click(); });
  dom.dropzone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); dom.fileInput.click(); }
  });
  dom.fileInput.addEventListener('change', function () {
    if (dom.fileInput.files && dom.fileInput.files.length) requestSend(dom.fileInput.files);
    dom.fileInput.value = '';
  });

  var dragDepth = 0;
  function hasFiles(e) {
    var dt = e.dataTransfer;
    if (!dt) return false;
    var types = dt.types || [];
    for (var i = 0; i < types.length; i++) if (types[i] === 'Files') return true;
    return false;
  }
  window.addEventListener('dragenter', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    document.body.classList.add('is-dragging');
  });
  window.addEventListener('dragover', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
  });
  window.addEventListener('dragleave', function (e) {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) document.body.classList.remove('is-dragging');
  });
  window.addEventListener('drop', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('is-dragging');
    if (state.stopped) return;
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) requestSend(e.dataTransfer.files);
  });

  // -------------------------------------------------------------------------
  // 服务信息（主机邀请横幅 / 停止服务按钮）
  // -------------------------------------------------------------------------
  function loadInfo() {
    fetch('/api/info', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('bad');
      return r.json();
    }).then(function (info) {
      state.info = info;
      state.isHost = !!info.isHost;
      if (info.tunnel) state.tunnel = info.tunnel;
      state.tunnelProviders = Array.isArray(info.tunnelProviders) ? info.tunnelProviders : ['cloudflared', 'ssh'];
      renderInfo();
      renderTunnel();
    }).catch(function () { /* 离线状态由 SSE 探测处理 */ });
  }

  function renderInfo() {
    var info = state.info; if (!info) return;
    if (info.isHost) {
      dom.share.hidden = false;
      var urls = Array.isArray(info.urls) ? info.urls : [];
      dom.shareExtra.replaceChildren();
      if (urls.length) {
        dom.shareUrl.textContent = urls[0];
        dom.copyUrl.hidden = false;
        dom.copyUrl.dataset.url = urls[0];
        dom.shareHint.textContent = '同一 Wi-Fi 或网线连接，对方用浏览器打开即可，无需安装任何软件';
        if (urls.length > 1) {
          dom.shareExtra.hidden = false;
          dom.shareExtra.append(h('span', { text: '其他网卡：' }));
          urls.slice(1).forEach(function (u) {
            var chip = h('button', { type: 'button', class: 'share-chip', title: '点击复制', text: u });
            chip.addEventListener('click', function () { copyWithFeedback(u, null); });
            dom.shareExtra.append(chip);
          });
        } else {
          dom.shareExtra.hidden = true;
        }
      } else {
        dom.shareUrl.textContent = 'http://localhost:' + info.port;
        dom.copyUrl.hidden = true;
        dom.shareHint.textContent = '未检测到局域网地址：请确认这台电脑已连接 Wi-Fi 或网线';
        dom.shareExtra.hidden = true;
      }
      dom.stopBtn.hidden = false;
      dom.footerNote.textContent = '文件经本机中转暂存，停止服务后自动清空 · 仅同一局域网可见';
    } else {
      dom.share.hidden = true;
      dom.stopBtn.hidden = true;
      dom.footerNote.textContent = info.viaTunnel
        ? '已通过公网隧道连接到 ' + (info.hostname || '主机') + ' · 传输完成后请让主机关闭隧道'
        : '已连接到 ' + (info.hostname || '主机') + ' · 同一局域网直连';
      // 首次以访客身份连接且未手动设置名称：提示一次可以自定义设备名
      if (!customName && readStorage(localStorage, HINT_KEY) !== '1') {
        writeStorage(localStorage, HINT_KEY, '1');
        setTimeout(function () { toast('想显示真实设备名？', '点右上角你的名字即可修改，只需设置一次'); }, 900);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 公网隧道卡片（仅主机页面显示）
  // -------------------------------------------------------------------------
  var PROVIDER_NAMES = { cloudflared: 'Cloudflare 隧道', ssh: 'SSH 隧道', cmd: '自定义隧道' };

  function tunnelBtn(label, cls, onClick) {
    var b = h('button', { type: 'button', class: 'btn btn-sm ' + cls, text: label });
    b.addEventListener('click', onClick);
    return b;
  }

  function eyebrowNode(text, spinner) {
    return h('span', { class: 'tunnel-eyebrow' },
      spinner ? h('span', { class: 'spinner', 'aria-hidden': 'true' }) : h('span', { class: 'tunnel-eyebrow-icon', html: ICONS.globe }),
      document.createTextNode(text)
    );
  }

  function renderTunnel() {
    if (!state.isHost || state.stopped) { dom.tunnel.hidden = true; return; }
    var t = state.tunnel || { status: 'off', provider: null, url: null, error: null };
    var custom = state.tunnelProviders.indexOf('custom') >= 0;
    dom.tunnel.hidden = false;
    dom.tunnel.dataset.status = t.status || 'off';
    dom.tunnel.replaceChildren();

    if (t.status === 'ready' && t.url) {
      var providerName = PROVIDER_NAMES[t.provider] || '隧道';
      var main = h('div', { class: 'tunnel-main' },
        eyebrowNode('公网隧道已开启 · ' + providerName, false),
        h('p', { class: 'tunnel-url', title: t.url, text: t.url })
      );
      var copyBtn = h('button', { type: 'button', class: 'btn btn-sm btn-orange' },
        h('span', { class: 'btn-icon', html: ICONS.copy }),
        h('span', { class: 'btn-label', text: '复制地址' })
      );
      copyBtn.addEventListener('click', function () { copyWithFeedback(t.url, copyBtn); });
      var actions = h('div', { class: 'tunnel-actions' }, copyBtn, tunnelBtn('关闭隧道', 'btn-outline', function () { stopTunnel(); }));
      var note = h('p', { class: 'tunnel-note', text: '这是公开链接：任何拿到地址的人都能在服务运行期间访问，用完请关闭隧道或停止服务。经隧道上传单个文件建议不超过 100 MB。' });
      dom.tunnel.append(main, actions, note);
      return;
    }

    if (t.status === 'starting') {
      var providerName2 = PROVIDER_NAMES[t.provider] || '隧道';
      var main2 = h('div', { class: 'tunnel-main' },
        eyebrowNode('正在建立公网隧道…', true),
        h('p', { class: 'tunnel-text', text: '正在通过 ' + providerName2 + ' 建立隧道，并确认公网地址可以访问，通常需要几秒到二十几秒。' })
      );
      dom.tunnel.append(main2, h('div', { class: 'tunnel-actions' }, tunnelBtn('取消', 'btn-outline', function () { stopTunnel(); })));
      return;
    }

    if (t.status === 'error') {
      var main3 = h('div', { class: 'tunnel-main' },
        eyebrowNode('公网隧道未开启', false),
        h('p', { class: 'tunnel-error', text: t.error || '隧道建立失败，请重试。' })
      );
      var actions3 = h('div', { class: 'tunnel-actions' });
      var retryProvider = (t.provider === 'cmd' || !t.provider) ? 'cloudflared' : t.provider;
      actions3.append(tunnelBtn('重试', 'btn-ink', function () { startTunnel(t.provider === 'cmd' ? '' : retryProvider); }));
      if (!custom) {
        if (t.provider === 'ssh') actions3.append(tunnelBtn('改用 Cloudflare 隧道', 'btn-outline', function () { startTunnel('cloudflared'); }));
        else actions3.append(tunnelBtn('改用 SSH 隧道', 'btn-outline', function () { startTunnel('ssh'); }));
      }
      dom.tunnel.append(main3, actions3);
      return;
    }

    // off
    var main4 = h('div', { class: 'tunnel-main' },
      eyebrowNode('跨网段 · 外网访问', false),
      h('p', { class: 'tunnel-title', text: '对方和你不在一网段？' }),
      h('p', { class: 'tunnel-text', text: '开启公网隧道会生成一个临时公网地址，对方在任何网络下用浏览器打开就能连上，不需要安装任何东西。' })
    );
    var actions4 = h('div', { class: 'tunnel-actions' });
    if (custom) {
      actions4.append(tunnelBtn('开启隧道', 'btn-ink', function () { startTunnel(''); }));
    } else {
      actions4.append(tunnelBtn('SSH 隧道', 'btn-ink', function () { startTunnel('ssh'); }));
      actions4.append(tunnelBtn('Cloudflare 隧道', 'btn-outline', function () { startTunnel('cloudflared'); }));
    }
    var note4 = h('p', { class: 'tunnel-note', text: custom
      ? '使用启动时指定的自定义隧道命令；隧道地址是公开链接，用完请关闭。'
      : 'SSH 隧道走 localhost.run 免费线路，兼容性更好（在代理 / TUN 环境下也能用），但速度较慢；Cloudflare 隧道通常更快，但可能被代理 / TUN 拦截。隧道地址是公开链接，用完请关闭。' });
    dom.tunnel.append(main4, actions4, note4);
  }

  function startTunnel(provider) {
    if (state.tunnelBusy) return;
    state.tunnelBusy = true;
    var q = provider ? ('?provider=' + encodeURIComponent(provider)) : '';
    fetch('/api/tunnel' + q, { method: 'POST' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error((d && d.error) || ('开启失败（' + r.status + '）'));
        if (d && d.tunnel) { state.tunnel = d.tunnel; renderTunnel(); }
      });
    }).catch(function (err) {
      toast('无法开启隧道', err && err.message ? err.message : String(err));
    }).then(function () { state.tunnelBusy = false; });
  }

  function stopTunnel() {
    if (state.tunnelBusy) return;
    state.tunnelBusy = true;
    fetch('/api/tunnel', { method: 'DELETE' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error((d && d.error) || ('关闭失败（' + r.status + '）'));
        if (d && d.tunnel) state.tunnel = d.tunnel;
        renderTunnel();
        toast('隧道已关闭');
      });
    }).catch(function (err) {
      toast('关闭隧道失败', err && err.message ? err.message : String(err));
    }).then(function () { state.tunnelBusy = false; });
  }

  // -------------------------------------------------------------------------
  // 复制（兼容非安全上下文：局域网 http 下没有 navigator.clipboard）
  // -------------------------------------------------------------------------
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (err) { return false; }
  }
  function copyWithFeedback(text, btn) {
    copyText(text).then(function (ok) {
      if (!ok) { toast('复制失败', '请手动选中地址后复制'); return; }
      toast('已复制地址', text);
      if (btn) {
        if (!btn.dataset.label) btn.dataset.label = btn.textContent.trim();
        var labelEl = btn.querySelector('.btn-label') || btn.querySelector('span:not(.btn-icon)') || btn;
        labelEl.textContent = '已复制 ✓';
        clearTimeout(btn._copyTimer);
        btn._copyTimer = setTimeout(function () { labelEl.textContent = btn.dataset.label; }, 1600);
      }
    });
  }
  dom.copyUrl.addEventListener('click', function () {
    var url = dom.copyUrl.dataset.url;
    if (url) copyWithFeedback(url, dom.copyUrl);
  });

  // -------------------------------------------------------------------------
  // 设备名称修改（默认自动识别；手动设置后保存在本机）
  // -------------------------------------------------------------------------
  dom.meBtn.addEventListener('click', function () {
    if (dom.nameDialog.open) return;
    dom.nameInput.value = myName;
    dom.nameReset.hidden = !customName;
    dom.nameDialog.showModal();
    setTimeout(function () { dom.nameInput.focus(); dom.nameInput.select(); }, 30);
  });
  dom.nameCancel.addEventListener('click', function () { dom.nameDialog.close(); });
  dom.nameReset.addEventListener('click', function () {
    dom.nameDialog.close();
    if (!customName) return;
    customName = null;
    removeStorage(localStorage, NAME_KEY);
    detectClientAutoName().then(function (n) {
      myName = n;
      renderMe();
      connect();
      toast('已恢复自动设备名', '当前自动识别为“' + myName + '”');
    });
  });
  dom.nameForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var v = dom.nameInput.value.replace(/\s+/g, ' ').trim().slice(0, 24);
    if (!v) { dom.nameInput.focus(); return; }
    dom.nameDialog.close();
    if (v === myName && customName) return;
    customName = v;
    myName = v;
    writeStorage(localStorage, NAME_KEY, myName);
    renderMe();
    connect();
    toast('设备名称已更新', '其他设备现在会看到“' + myName + '”');
  });
  dom.nameDialog.addEventListener('click', function (e) {
    if (e.target === dom.nameDialog) dom.nameDialog.close();
  });

  // -------------------------------------------------------------------------
  // 停止服务（仅主机页面可见；服务端还会校验是否来自本机）
  // -------------------------------------------------------------------------
  dom.stopBtn.addEventListener('click', function () {
    var sure = window.confirm('停止服务后，所有设备都会断开，暂存文件也会被清空。确定停止吗？');
    if (!sure) return;
    dom.stopBtn.disabled = true;
    fetch('/api/shutdown', { method: 'POST' }).then(function (r) {
      if (!r.ok) {
        return r.json().catch(function () { return {}; }).then(function (d) { throw new Error((d && d.error) || '停止失败'); });
      }
      stopClient();
    }).catch(function (err) {
      dom.stopBtn.disabled = false;
      toast('停止服务失败', err && err.message ? err.message : String(err));
    });
  });

  function stopClient() {
    state.stopped = true;
    state.connected = false;
    if (es) { try { es.close(); } catch (e) {} es = null; }
    state.transfers.forEach(function (t) {
      if (t.status === 'uploading' && t.xhr) { try { t.xhr.abort(); } catch (e) {} }
    });
    document.body.classList.add('is-stopped');
    dom.meBtn.disabled = true;
    dom.share.hidden = true;
    dom.stopBtn.hidden = true;
    dom.tunnel.hidden = true;
    setConn('offline');
    toast('服务已停止', '其他设备已断开连接');
  }

  // -------------------------------------------------------------------------
  // 启动
  // -------------------------------------------------------------------------
  renderMe();
  renderPeers();
  renderTargets();
  renderFiles();
  renderTunnel();
  if (customName) {
    connect();
  } else {
    detectClientAutoName().then(function (n) {
      if (!customName) { myName = n; renderMe(); }
      connect();
    });
  }

  window.addEventListener('beforeunload', function () {
    if (es) { try { es.close(); } catch (e) {} }
  });
})();
