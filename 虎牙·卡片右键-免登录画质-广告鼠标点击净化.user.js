// ==UserScript==
// @name         虎牙·卡片右键/免登录画质/广告鼠标点击净化
// @namespace    local.huya.suite
// @version      3.4.7
// @license      MIT
// @description  直播分类卡片右键即直播间链接 · 免登录自动切换高画质 · 全站广告净化 + 鼠标拾取屏蔽 + 剧场模式
// @author       ONLY L
// @match        *://*.huya.com/*
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      udblgn.huya.com
// @run-at       document-start
// @noframes
// ==/UserScript==

/*
 * 脚本初衷是因为在直播分类的直播间卡片中右键只指向了直播间封面图片，没有指向链接可得的“新标签页/无痕窗口/隐私窗口打开”的选项。
 * 
 * 解决后加入了画质和净化功能，代码使用ai工具，未参考其他作者来源。
 * 
 * 画质默认选10M以内最高选项，不同需求在播放器自行切换。
 * 
 * 广告净化默认留下榜单和聊天区，在右下角选项里可自主勾选屏蔽内容，更多元素屏蔽使用拾取功能。
 */

(function () {
  'use strict';

  /* ============================================================
   * 0. 公共层：环境 / 存储 / 工具
   * ========================================================== */

  const VERSION = '3.4.7';
  const IS_TOP = (() => { try { return window.top === window.self; } catch (e) { return false; } })();
  const HAS_GM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;

  const log = (...a) => { try { console.log('%c[虎牙三合一]', 'color:#02a6ff;font-weight:600', ...a); } catch (e) { /* 忽略 */ } };

  const KEY = {
    rules:  'hyc_rules_v1',
    custom: 'hyc_custom_v1',
    cfg:    'hyc_cfg_v1',
    link:   'hyc_lc_enabled_v3',
    auto:   'huya_auto_max_quality',
    fake:   'huya_fake_uid',
    anon:   'huya_anon_uid'
  };

  const store = {
    get(key, def) {
      try {
        if (HAS_GM) { const v = GM_getValue(key, null); return v == null ? def : v; }
        const raw = localStorage.getItem(key);
        return raw === null ? def : JSON.parse(raw);
      } catch (e) { return def; }
    },
    set(key, val) {
      try { HAS_GM ? GM_setValue(key, val) : localStorage.setItem(key, JSON.stringify(val)); }
      catch (e) { /* 隐私模式静默失败 */ }
    }
  };

  const clamp = (v, lo, hi, def) => {
    if (v == null || v === '') return def; // Number(null) 是 0，不拦住会被夹到下限
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
  };

  /* 登录弹窗抑制用的常量（启动最早阶段就要用，放在最前面）
   * 现行虎牙只有一个 #HUYA-UDBSdkLgn，mask / box 都是它的子节点，父节点隐藏即可；
   * 其余旧选择器（#login-dialog 等）在现行页面已不存在，只留一个通用兜底。 */
  const LOGIN_SEL = '#HUYA-UDBSdkLgn,.udb-login-wrap';
  const LOGIN_OPEN = 'hyc-login-open';     // html 上有此类 → 放行登录框（点登录/菜单主动开）

  /* 播放器 / 聊天区里定时冒出的登录引导条（实测 #player-login-guide-tip 会周期性显示），
   * 纯广告性质、与登录表单无关，无条件压掉，不参与「点登录放行」的开关 */
  const LOGIN_PROMPT_SEL = '#player-login-guide-tip,.player-login-guide-text,[class*="loginTips" i]';

  // 登录表单：只在「用户主动要求登录」时放行，其余任何时候都压掉。
  // 不再因为「疑似真实登录态」整体停用——真实登录的用户本来就不会看到登录提示，
  // 而这个判据一旦误判，屏蔽就会静默全失效，观看一会儿后照常弹框。
  const loginCss = () => LOGIN_SEL.split(',')
    .map(s => 'html:not(.' + LOGIN_OPEN + ') ' + s.trim())
    .join(',') + '{display:none!important}' +
    LOGIN_PROMPT_SEL + '{display:none!important}';

  // 选择器合法性校验：语法非法的直接拒收，防止一条坏规则污染整份样式
  const validSel = (sel) => {
    if (typeof sel !== 'string' || !sel || sel.length > 300) return false;
    try { document.querySelector(sel); return true; } catch (e) { return false; }
  };

  const esc = (s) => String(s).replace(/[&<>"']/g, m => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]
  ));

  const ready = (fn) => {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  };

  /* ============================================================
   * A. 画质：免登录最高画质
   *
   * 依据 vplayer.js 默认码率函数 tt(t)：
   *   if (!y.isLogin) {                       // isLogin = parseInt(cookie.yyuid) > 0
   *     return y.curBitRate = y.bitRateList1[last].iBitRate;   // 未登录强制最低档
   *   }
   *   var s = Math.min(cookie.videoBitRate, hyPlayerConfig.stream.iWebDefaultBitRate);
   * 因此必须同时改：① yyuid ② iWebDefaultBitRate ③ videoBitRate
   * ========================================================== */

  const Q_CAP = 10000;                 // 画质上限（kbps），10M 以内；默认码率也接管成这个值
  const ANON_TTL = 6 * 3600 * 1000;
  const MARK_COOKIE = 'hyc_uid';       // 脚本自己写入的 uid，用于识别「不是真实账号」

  let qualityAuto = !!store.get(KEY.auto, true);
  let qFakeUid = store.get(KEY.fake, '');
  let qAnon = (() => {
    try { return JSON.parse(store.get(KEY.anon, '{}')) || {}; }
    catch (e) { return {}; }
  })();
  let qFetching = false;
  let qHyConfig = null;
  let qTries = 0, qTick = 0, qDone = false;
  let qTimer = null;          // 自动切档的轮询器，随时可停
  let qLockSweep = 0;         // 菜单解锁巡检器（仅直播间页）
  let qRepair = null, qFixes = 0;   // 默认码率的兜底修补窗口
  let qSelfClick = false;     // 标记「这次点击是脚本自己派发的」
  let qUserOwns = false;      // 用户手动选过画质 → 控制权永久交还
  let loginPaused = false;    // 菜单手动关闭登录屏蔽（本次会话）
  let loginIntent = false;    // 用户自己点了「登录」→ 放行，关闭弹窗后自动撤销

  function qReadCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  function qWriteCookie(name, value, maxAge) {
    const domain = /(^|\.)huya\.com$/.test(location.hostname) ? '; domain=.huya.com' : '';
    const life = (maxAge === 0) ? '; max-age=0' : '; max-age=31536000';
    document.cookie = name + '=' + value + '; path=/' + domain + life + '; SameSite=Lax';
  }

  function qApplyUid(uid, kind) {
    qWriteCookie('yyuid', uid);
    qWriteCookie('udb_uid', uid);
    qWriteCookie(MARK_COOKIE, uid);
    qWriteCookie('videoBitRate', String(Q_CAP));
    log('身份写入（' + kind + ' uid=' + uid + '）');
  }

  // 官方匿名登录换取真实 uid，避免伪造值污染账号状态
  function qFetchAnon(cb) {
    if (qFetching) return;
    qFetching = true;
    const fail = (why, e) => {
      qFetching = false;                 // 三个回调都要复位，否则一次异常会永久锁死换身份
      log('匿名登录' + why, e || '');
      cb && cb(null);
    };
    try {
      GM_xmlhttpRequest({
        method: 'POST',
        url: 'https://udblgn.huya.com/web/anonymousLogin',
        headers: {
          'Content-Type': 'application/json',
          'Origin': 'https://www.huya.com',
          'Referer': 'https://www.huya.com/'
        },
        data: JSON.stringify({ appId: 5002, byPass: 3, context: '', version: '2.4', data: {} }),
        timeout: 10000,
        onload(res) {
          qFetching = false;
          let uid = null;
          try {
            const j = JSON.parse(res.responseText);
            const u = j && j.data && String(j.data.uid || '');
            if (j.returnCode === 0 && /^\d+$/.test(u) && Number(u) > 0) uid = u;
          } catch (e) { /* 解析失败走兜底 */ }
          if (uid) {
            qAnon = { uid: uid, ts: Date.now() };
            store.set(KEY.anon, JSON.stringify(qAnon));
            log('获取匿名 uid=' + uid + '，下次进直播间生效');
          } else {
            log('匿名登录失败，沿用占位 uid');
          }
          cb && cb(uid);
        },
        onerror() { fail('网络错误'); },
        ontimeout() { fail('超时'); }
      });
    } catch (e) {
      fail('发起失败', e);              // 例如未授权 @connect，此时同步抛错
    }
  }

  function qEnsureLogin() {
    const cur = qReadCookie('yyuid');
    const anonUid = qAnon.uid || '';
    // 标记 cookie 与存储记录任一命中即视为脚本自己写的 uid
    const known = [qFakeUid, anonUid, qReadCookie(MARK_COOKIE)].filter(Boolean);

    // 非本脚本写入的 uid → 真实账号，完全不干预
    if (cur && known.indexOf(cur) < 0) {
      log('检测到真实登录态，跳过身份注入');
      qWriteCookie('videoBitRate', String(Q_CAP));
      return;
    }

    if (anonUid && (Date.now() - (qAnon.ts || 0)) < ANON_TTL) {
      if (cur !== anonUid) qApplyUid(anonUid, '匿名');
      return;
    }

    // 无缓存 / 已过期：先用占位 uid 保证本次进房即最高画质，后台再换真 uid
    if (!qFakeUid) {
      qFakeUid = String(Math.floor(Math.random() * 900000000) + 100000000);
      store.set(KEY.fake, qFakeUid);
    }
    qApplyUid(known.indexOf(cur) >= 0 ? cur : qFakeUid, '占位');
    qFetchAnon(uid => { if (uid) qApplyUid(uid, '匿名'); });
  }

  // 换一个全新的匿名身份：清缓存 + 删 cookie，换到真 uid 后再刷新
  // 必须连 cookie 一起删——只清缓存会让旧 uid 在下次加载时被 qEnsureLogin 误判为「真实账号」
  function qRefetchIdentity() {
    if (qFetching) { toast('正在获取新身份，请稍候'); return; }

    qWriteCookie('yyuid', '', 0);
    qWriteCookie('udb_uid', '', 0);
    qWriteCookie(MARK_COOKIE, '', 0);
    store.set(KEY.anon, '');
    store.set(KEY.fake, '');
    qAnon = {};
    qFakeUid = '';

    toast('正在换新身份…');
    qFetchAnon(uid => {
      if (uid) { qApplyUid(uid, '新匿名'); toast('已换新身份 · uid=' + uid + '，即将刷新'); }
      else { toast('接口未返回 uid，刷新后沿用占位身份'); }
      setTimeout(() => location.reload(), 600);
    });
  }

  // 默认码率写在页面内联 hyPlayerConfig.stream.iWebDefaultBitRate（单位 kbps），用访问器拦下赋值。
  // 接管值 = 选档上限，这样播放器自己的默认档也落在上限以内，点击切换只做兜底。
  const RATE_KEYS = /^(aBTestDefaultBitrate|iABTestDefaultBitrate|iWebDefaultBitRate|iDefaultBitRate)$/;

  function qPatchBitrate(node, depth) {
    if (!node || typeof node !== 'object' || depth > 8) return;
    for (const k in node) {
      if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
      const v = node[k];
      if (typeof v === 'number' && RATE_KEYS.test(k) && v !== Q_CAP) {
        node[k] = Q_CAP;
        log('默认码率修正 ' + k + ': ' + v + ' → ' + Q_CAP);
      } else if (v && typeof v === 'object') {
        qPatchBitrate(v, depth + 1);
      }
    }
  }

  // 30 秒的兜底修补窗口：线路切换 / 播放器重建会重新赋值 config，由 setter 再arm 一次
  function qRepairArm() {
    if (qRepair || qUserOwns) return;   // 用户手动选过画质就不再抢默认码率
    qFixes = 0;
    qRepair = setInterval(() => {
      if (qHyConfig) { try { qPatchBitrate(qHyConfig, 0); } catch (e) { /* 忽略 */ } }
      if (++qFixes > 120) { clearInterval(qRepair); qRepair = null; }
    }, 250);
  }

  try {
    Object.defineProperty(W, 'hyPlayerConfig', {
      configurable: true,
      enumerable: true,
      get() { return qHyConfig; },
      set(v) {
        qHyConfig = v;
        try { qPatchBitrate(v, 0); } catch (e) { /* 结构差异忽略 */ }
        qRepairArm();                    // 换线路重建实例后继续兜底修补
        log('已接管 hyPlayerConfig');
      }
    });
  } catch (e) {
    log('hyPlayerConfig 劫持失败，退回菜单解锁', e);
  }

  // 菜单常驻在折叠面板里（display:none），不能按可见性过滤，否则永远取不到
  function qGetItems() {
    const lists = document.querySelectorAll('.player-videotype-list');
    for (let i = 0; i < lists.length; i++) {
      const lis = lists[i].querySelectorAll('li');
      if (lis.length) return Array.prototype.slice.call(lis);
    }
    return Array.prototype.slice.call(document.querySelectorAll('[class*="videotype"] li'));
  }

  // 菜单项可用性由播放器写在 jQuery data('data').status 上
  function qUnlock(items) {
    const $ = W.jQuery || W.$;
    Array.prototype.forEach.call(items, el => {
      el.classList.remove('disabled', 'is-disabled', 'forbidden', 'lock');
      el.removeAttribute('disabled');
      el.style.pointerEvents = 'auto';
      if ($ && $.fn && $.fn.data) {
        try {
          const d = $(el).data('data');
          if (d && typeof d === 'object' && d.status !== 1) { d.status = 1; $(el).data('data', d); }
        } catch (e) { /* 忽略 */ }
      }
    });
  }

  // 顶层档位（列表首项）的 iBitRate 常为 0，实际码率等于源码率 gameLiveInfo.bitRate
  function qSourceRate() {
    try {
      const d = qHyConfig && qHyConfig.stream && qHyConfig.stream.data && qHyConfig.stream.data[0];
      const r = d && d.gameLiveInfo && d.gameLiveInfo.bitRate;
      if (typeof r === 'number' && r > 0) return r;
    } catch (e) { /* 忽略 */ }
    return null;
  }

  // 按菜单文字在 vMultiStreamInfo 里反查真实码率（iBitRate 为 0 的档同样取源码率）
  function qStreamRate(label) {
    try {
      const list = qHyConfig && qHyConfig.stream && qHyConfig.stream.vMultiStreamInfo;
      if (!list || !list.length || !label) return null;
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        const name = it && it.sDisplayName;
        if (!name || !(label === name || label.indexOf(name) === 0 || name.indexOf(label) === 0)) continue;
        if (typeof it.iBitRate === 'number' && it.iBitRate > 0) return it.iBitRate;
        if (it.iBitRate === 0) return qSourceRate();
      }
    } catch (e) { /* 忽略 */ }
    return null;
  }

  // 菜单项码率（kbps）。优先 jQuery data；iBitRate 为 0 的档位（蓝光30M/20M、无蓝光房间的顶层超清等）
  // 需换算成真实码率，不能当不可读跳过，否则会越过超清误选流畅
  function qItemRate(el) {
    const $ = W.jQuery || W.$;
    if ($ && $.fn && $.fn.data) {
      try {
        const d = $(el).data('data');
        if (d && typeof d === 'object') {
          if (typeof d.iBitRate === 'number' && d.iBitRate > 0) return d.iBitRate;
          if (typeof d.bitrate === 'number' && d.bitrate > 0) return d.bitrate;
          if (d.iBitRate === 0) {
            const r = qSourceRate();
            if (r) return r;
          }
        }
      } catch (e) { /* 忽略 */ }
    }
    const label = (el.textContent || '').replace(/\s+/g, ' ').trim();
    const m = label.match(/(\d+(?:\.\d+)?)\s*M/i);
    if (m) return Math.round(parseFloat(m[1]) * 1000);
    return qStreamRate(label);
  }

  // 目标档：码率 ≤ 上限的最高一档（菜单按高 → 低排列，取首个命中项）。
  // 一档都不 ≤ 上限（例如只有 30M / 20M / 超清 / 流畅，且拿不到超清码率）时，
  // 退到「能读到码率里最低的那档」，绝不能退回码率表首项，否则会切到 30M。
  function qPickTarget(items) {
    let lowest = null, lowestRate = Infinity;
    for (let i = 0; i < items.length; i++) {
      const rate = qItemRate(items[i]);
      if (rate === null) continue;
      if (rate <= Q_CAP) return items[i];
      if (rate < lowestRate) { lowestRate = rate; lowest = items[i]; }
    }
    if (lowest) { log('没有 ≤' + Q_CAP + ' 的档位，退到最低档 ' + lowestRate + ' kbps'); return lowest; }
    log('菜单项码率均不可读，退回首项');
    return items[0];
  }

  function qIsSelected(el) {
    if (el.getAttribute('aria-selected') === 'true') return true;
    return /(^|\s)(active|selected|current|checked)(\s|$)/.test(el.className || '');
  }

  function qClick(el) {
    qSelfClick = true;
    try {
      try { el.click(); }
      catch (e) {
        el.dispatchEvent(new (W.MouseEvent || MouseEvent)('click', { bubbles: true, cancelable: true }));
      }
      return true;
    } catch (e) { log('点击失败', e); return false; }
    finally { qSelfClick = false; }
  }

  // 只认播放器自己标的选中态：地址栏 ratio 参数那条判断实测取不到，已移除
  function qAtTop(el) {
    return !!el && qIsSelected(el);
  }

  function qLabel(el) {
    if (!el) return '';
    return (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 12);
  }

  // 停止接管：清轮询器，之后无论用户怎么选都不再干预
  function qStopAuto(reason) {
    qDone = true;
    if (qTimer) { clearInterval(qTimer); qTimer = null; }
    if (reason) log(reason);
  }

  // 进房时开一次接管窗口：到顶 / 试满 3 次 / 用户手动点击，任一命中即停
  // force 仅用于用户主动打开开关时即时生效；进房路径交给首个周期，避免连点两次同一档
  function qStartAutoWatch(force) {
    if (qTimer) clearInterval(qTimer);
    qTick = 0;
    qTimer = setInterval(() => {
      if (qDone || ++qTick > 90) { qStopAuto(); return; }
      qSwitch(false);
    }, 2000);
    if (force) qSwitch(true);
  }

  function qSwitch(force) {
    if (!force && (!qualityAuto || qDone)) return false;
    const items = qGetItems();
    if (!items.length) {
      // 只在直播间页提示：别的页面本来就没有清晰度菜单，进房后会自动重试
      if (force && isRoomPage()) toast('没找到清晰度菜单：先手动点开一次播放器的画质列表');
      return false;
    }

    qUnlock(items);
    const target = qPickTarget(items);    // 10M 以内最高档
    if (!force && qAtTop(target)) { qStopAuto('已在目标画质，交还控制权'); return true; }
    if (!force && qTries >= 3) { qStopAuto('切档重试已达上限，交还控制权'); return false; }

    qTries++;
    qClick(target);
    log('切换画质（第 ' + qTries + ' 次）→ ' + qLabel(target) + '（上限 ' + Q_CAP + ' kbps）');
    return true;
  }

  // 直播间地址形如 /昵称 或 /房间号，单段路径；首页 /、分类 /g/xx 以及下面这些单段非直播间页都排除
  const NON_ROOM = /^\/(search|myfollow|video|topic|user|l|g|m|act|mall|pay)(\/|$)/i;
  const isRoomPage = () => /^\/[^/]+\/?$/.test(location.pathname) && !NON_ROOM.test(location.pathname);

  let qRoomPath = '';

  // 是否还有被锁住的菜单项：线路切换 / 播放器重建后 hyya 会把菜单重建成「未登录锁定」态
  function qAnyLocked(items) {
    const $ = W.jQuery || W.$;
    for (let i = 0; i < items.length; i++) {
      const el = items[i];
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return true;
      if (/(^|\s)(disabled|is-disabled|forbidden|lock)(\s|$)/.test(el.className || '')) return true;
      if ($ && $.fn && $.fn.data) {
        try {
          const d = $(el).data('data');
          if (d && typeof d === 'object' && d.status === 0) return true;
        } catch (e) { /* 忽略 */ }
      }
    }
    return false;
  }

  // 只有「真的存在锁定项」时才动手，正常状态下就是一次 querySelectorAll
  function qSweepNow() {
    if (!isRoomPage()) return;
    const items = qGetItems();
    if (items.length && qAnyLocked(items)) {
      qUnlock(items);
      log('清晰度菜单被重新锁定，已再次解锁');
    }
  }

  let qLockSweepOn = 0;
  function qLockSweepStart() {
    if (qLockSweepOn) return;
    qLockSweepOn = 1;
    qLockSweep = setInterval(() => {
      if (!isRoomPage()) { clearInterval(qLockSweep); qLockSweep = 0; qLockSweepOn = 0; return; }
      qSweepNow();
    }, 2000);
  }

  function qLockSweepStop() {
    qLockSweepOn = 0;
    if (qLockSweep) { clearInterval(qLockSweep); qLockSweep = 0; }
  }

  // 进（换）房间：路径变了就重置一次接管窗口，否则 SPA 站内换房后 qDone 仍是 true，新房间不再自动选档
  function qEnterRoom() {
    // 离开直播间：立刻收掉轮询器，否则它会在首页空转到 3 分钟上限
    if (!isRoomPage()) {
      if (qTimer) qStopAuto('已离开直播间，停止自动切档');
      qLockSweepStop();
      qRoomPath = '';
      return;
    }
    if (location.pathname === qRoomPath) return;
    qRoomPath = location.pathname;
    qDone = false; qTries = 0;
    qLockSweepStart();
    qSweepNow();
    if (qualityAuto && !qUserOwns) qStartAutoWatch(false);
  }

  function setQualityAuto(v) {
    qualityAuto = !!v;
    store.set(KEY.auto, qualityAuto);
    toast('自动高画质（10M 以内）：' + (qualityAuto ? '开' : '关'));
    if (qualityAuto) {
      qDone = false; qTries = 0; qUserOwns = false;
      // 非直播间页没有清晰度菜单，不白跑一次；进房时由 qEnterRoom 接管
      if (isRoomPage()) qStartAutoWatch(true);
    } else {
      qStopAuto();
    }
    renderBody();
  }

  /* ============================================================
   * B. 卡片右键 → 直播间链接
   *
   * 两套手段互为备份：
   *   1. 给卡片内原本没有 href 的 <a> 补上地址（不依赖布局，最耐改版）
   *   2. 铺满卡片的透明 <a>（覆盖标题、底部信息条这类没有 <a> 的区域）
   * 关键约束：覆盖层必须常态可命中 —— Chrome 在 pointerdown 之前就完成命中测试，
   * 事件里再插入的节点对当次右键无效。
   * ========================================================== */

  const LC_CARD = '.game-live-item';
  const LC_COVER = 'hyc-lc-cover';

  /* 卡片只出现在首页（/）、分类页（/l、/g/*）。直播间页恰恰是脚本负担最重的地方，
   * 却一个 .game-live-item 都没有，没必要给它挂全文档观察器 */
  const CARD_PAGE = /^\/(?:$|l(?:\/|$)|g(?:\/|$))/i;
  const isCardPage = () => CARD_PAGE.test(location.pathname);

  function lcReadFlag() {
    const v = store.get(KEY.link, null);
    if (v === null) {
      // 从旧版本 localStorage 迁移一次
      try {
        const lv = localStorage.getItem(KEY.link);
        if (lv !== null) return lv !== '0';
      } catch (e) { /* 忽略 */ }
      return true;
    }
    return v !== false;
  }

  let linkEnabled = lcReadFlag();

  const LC_CSS = [
    '.hyc-lc-rel{position:relative!important}',

    'a.' + LC_COVER + '{',
    'position:absolute!important;left:0!important;top:0!important;',
    'right:0!important;bottom:0!important;width:auto!important;height:auto!important;',
    'margin:0!important;padding:0!important;display:block!important;',
    'z-index:99!important;background:transparent!important;border:0!important;',
    'outline:0!important;text-decoration:none!important;cursor:pointer!important;',
    'font-size:0!important;line-height:0!important;overflow:hidden!important;',
    'color:transparent!important;text-indent:-9999px!important}',
    'a.' + LC_COVER + ':hover{background:transparent!important;text-decoration:none!important}',

    /* 游戏分类入口保持独立可点，浮到覆盖层之上 */
    '.game-live-item .txt .game-type{position:relative!important;z-index:100!important}',

    /* 标题自身的 :hover 变橙会被覆盖层挡掉，用卡片 hover 复刻 */
    '.game-live-item:hover .title{color:#f80!important}'
  ].join('');

  let lcStyleEl = null;

  function lcEnsureStyle() {
    if (lcStyleEl && lcStyleEl.isConnected) return;
    lcStyleEl = document.getElementById('hyc-lc-style');
    if (lcStyleEl) return;
    const root = document.head || document.documentElement;
    if (!root) return;
    lcStyleEl = document.createElement('style');
    lcStyleEl.id = 'hyc-lc-style';
    lcStyleEl.textContent = LC_CSS;
    root.appendChild(lcStyleEl);
  }

  // 新版分类页（Svelte）的 <a> 没有 href，地址藏在 URL 编码过的 data-url 里
  function lcUrl(raw) {
    let v = String(raw || '').trim();
    if (!v || v === '#' || /^javascript:/i.test(v)) return '';
    if (v.indexOf('%') >= 0) {
      try { v = decodeURIComponent(v).trim(); } catch (e) { /* 解码失败用原值 */ }
    }
    if (/^\/\//.test(v)) v = location.protocol + v;
    else if (/^\//.test(v)) v = location.protocol + '//' + location.host + v;

    let abs;
    try { abs = new URL(v, location.href); } catch (e) { return ''; }
    if (!/^https?:$/.test(abs.protocol)) return '';
    if (/^\/(g|act)\//.test(abs.pathname)) return '';   // 排除分类页、活动页
    return abs.href;
  }

  // data-url 优先：Svelte 切分类会复用节点只换 data-url，此时 href 是上一轮的旧地址
  function lcHref(card) {
    const holder = card.querySelector('a.js-live-card[data-url]') ||
      card.querySelector('a.video-info[data-url]');
    if (holder) {
      const u = lcUrl(holder.getAttribute('data-url'));
      if (u) return u;
    }
    const linked = card.querySelector('a.video-info[href]') ||
      card.querySelector('a.clickstat[href]') ||
      card.querySelector('a.title[href]');
    return linked ? lcUrl(linked.getAttribute('href')) : '';
  }

  function lcEnsureAnchorHref(card) {
    const anchors = card.querySelectorAll('a.video-info, a.js-live-card, a.title');
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      const ours = a.getAttribute('data-hyc-href') === '1';
      if (a.hasAttribute('href') && !ours) continue;    // 虎牙自己给的 href 不动

      const u = lcUrl(a.getAttribute('data-url'));
      if (!u) continue;

      if (a.getAttribute('href') !== u) a.setAttribute('href', u);
      a.setAttribute('data-hyc-href', '1');

      // 左键交还虎牙自身的 JS 跳转，避免叠加开两个标签
      if (!a.hycOnClick) {
        a.hycOnClick = (e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
        };
        a.addEventListener('click', a.hycOnClick, false);
      }
    }
  }

  function lcEnsureCover(card) {
    if (!card || card.nodeType !== 1) return;
    lcEnsureAnchorHref(card);

    const href = lcHref(card);
    const existing = card.querySelector(':scope > a.' + LC_COVER);

    if (existing) {                       // 已存在只做地址校准
      if (!href) { existing.remove(); return; }
      if (existing.getAttribute('href') !== href) existing.setAttribute('href', href);
      return;
    }
    if (!href) return;

    const c = document.createElement('a');
    c.className = LC_COVER;
    c.href = href;
    c.target = '_blank';
    c.rel = 'noopener noreferrer';
    c.tabIndex = -1;
    c.setAttribute('aria-hidden', 'true');

    try {
      if (getComputedStyle(card).position === 'static') card.classList.add('hyc-lc-rel');
    } catch (e) { /* 忽略 */ }

    card.appendChild(c);
  }

  function lcScan(root) {
    if (!root) return;
    if (root.nodeType === 1 && root.matches && root.matches(LC_CARD)) lcEnsureCover(root);
    if (!root.querySelectorAll) return;
    const list = root.querySelectorAll(LC_CARD);
    for (let i = 0; i < list.length; i++) lcEnsureCover(list[i]);
  }

  let lcObs = null, lcQueue = [], lcTimer = 0;

  function lcFlush() {
    lcTimer = 0;
    const batch = lcQueue;
    lcQueue = [];
    for (let i = 0; i < batch.length; i++) {
      const n = batch[i];
      if (!n.isConnected) continue;
      if (n.nodeType === 1 && n.matches && n.matches(LC_CARD)) lcEnsureCover(n);
      else if (n.closest) {
        const card = n.closest(LC_CARD);
        if (card) lcEnsureCover(card);
      }
    }
  }

  function lcSchedule() { if (!lcTimer) lcTimer = setTimeout(lcFlush, 180); }

  function lcStartObserve() {
    if (lcObs) return;
    const root = document.documentElement;
    if (!root) return;
    lcObs = new MutationObserver((recs) => {
      for (let i = 0; i < recs.length; i++) {
        const rec = recs[i];
        // 属性变更：Svelte 复用节点只换 data-url，childList 观察不到
        if (rec.type === 'attributes') {
          if (rec.target && rec.target.nodeType === 1) lcQueue.push(rec.target);
          continue;
        }
        const added = rec.addedNodes;
        for (let j = 0; j < added.length; j++) {
          const n = added[j];
          if (n.nodeType !== 1) continue;
          if (n.classList && n.classList.contains(LC_COVER)) continue;  // 跳过自己插入的
          lcQueue.push(n);
        }
      }
      if (lcQueue.length) lcSchedule();
    });
    lcObs.observe(root, {
      childList: true, subtree: true,
      attributes: true, attributeFilter: ['data-url', 'href']
    });
  }

  function lcStopObserve() {
    if (lcObs) { lcObs.disconnect(); lcObs = null; }
    lcQueue = [];
    if (lcTimer) { clearTimeout(lcTimer); lcTimer = 0; }
  }

  // 按页面类型开关观察器：进直播间就停，回首页 / 分类页再挂上
  function lcSync() {
    if (!linkEnabled) return;
    if (isCardPage()) {
      lcEnsureStyle();
      lcStartObserve();
      lcScan(document);
    } else {
      lcStopObserve();
    }
  }

  function lcTurnOn() {
    linkEnabled = true;
    lcSync();
    setTimeout(() => { if (linkEnabled) lcSync(); }, 1200);
    // SPA 切分类 / 进出直播间都靠全局换页探测（onNav）回调 lcSync，这里不再单独起轮询
  }

  function lcTurnOff() {
    linkEnabled = false;
    lcStopObserve();

    document.querySelectorAll('a.' + LC_COVER).forEach(el => el.remove());

    // 只删覆盖层不够：补在 <a> 上的 href 仍会被 Chrome 认作祖先链接
    document.querySelectorAll('[data-hyc-href]').forEach(a => {
      if (a.hycOnClick) { a.removeEventListener('click', a.hycOnClick, false); delete a.hycOnClick; }
      a.removeAttribute('href');
      a.removeAttribute('data-hyc-href');
    });

    document.querySelectorAll('.hyc-lc-rel').forEach(el => el.classList.remove('hyc-lc-rel'));

    // 样式表必须一并摘除：里面的 hover 变橙、game-type 层级是全局规则，
    // 只清节点会留下「标题莫名变橙」的残留
    const st = document.getElementById('hyc-lc-style');
    if (st) st.remove();
    lcStyleEl = null;
  }

  function setLinkEnabled(v) {
    linkEnabled = !!v;
    store.set(KEY.link, linkEnabled);
    if (linkEnabled) { lcTurnOn(); toast('已开启：卡片右键指向直播间'); }
    else { lcTurnOff(); toast('已关闭：卡片右键指向直播间'); }
    renderBody();
  }

  function linkDiagnose() {
    const cards = document.querySelectorAll(LC_CARD);
    const c0 = cards[0];
    const lines = [
      '卡片右键 v' + VERSION,
      '状态：' + (linkEnabled ? '运行中' : '已关闭 ←──── 失效原因'),
      '卡片：' + cards.length + '    覆盖层：' + document.querySelectorAll('a.' + LC_COVER).length,
      '样式表：' + (document.getElementById('hyc-lc-style') ? '已注入' : '缺失')
    ];

    if (c0) {
      lines.push('首卡地址：' + (lcHref(c0) || '取不到'));
      const a0 = c0.querySelector('a.video-info') || c0.querySelector('a[href]');
      lines.push('首卡链接：' + (a0 ? (a0.getAttribute('href') || '无 href') : '无 a'));

      const cover = c0.querySelector('a.' + LC_COVER);
      if (cover) {
        const cs = getComputedStyle(cover);
        lines.push('覆盖层：pointer-events=' + cs.pointerEvents + ' z-index=' + cs.zIndex);
      } else {
        lines.push('覆盖层：未插入');
      }

      const r = c0.getBoundingClientRect();
      if (r.width > 6 && r.height > 6) {
        const el = document.elementFromPoint(
          r.left + r.width / 2,
          Math.min(Math.max(r.top + 40, 6), innerHeight - 6)
        );
        let desc = 'null';
        if (el) {
          const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
          desc = el.tagName.toLowerCase() + (cls ? '.' + cls : '');
        }
        lines.push('卡片中心命中：' + desc);
      } else {
        lines.push('首卡不在视口内');
      }
    } else {
      lines.push('当前页面没有 .game-live-item（该功能只在首页 / 分类页有效）');
    }

    log(lines.join(' | '));

    const box = document.createElement('pre');
    box.textContent = lines.join('\n');
    box.style.cssText = [
      'position:fixed', 'right:16px', 'top:16px', 'z-index:2147483600',
      'margin:0', 'padding:12px 16px', 'border-radius:8px', 'max-width:52vw',
      'background:rgba(20,20,20,.94)',
      linkEnabled ? 'color:#e8e8e8' : 'color:#ff7a7a',
      'border:' + (linkEnabled ? '1px solid #3a3a3a' : '2px solid #ff5c5c'),
      'font:12px/1.7 Consolas,monospace', 'white-space:pre-wrap',
      'box-shadow:0 6px 24px rgba(0,0,0,.35)', 'cursor:pointer'
    ].join(';');
    box.title = '点击关闭';
    box.addEventListener('click', () => {
      // 只负责关掉浮层。要开启功能请走面板或脚本菜单，避免误触改变状态
      box.remove();
      if (!linkEnabled) toast('卡片右键当前为关闭状态，可在面板或脚本菜单中开启');
    });
    (document.body || document.documentElement).appendChild(box);
    setTimeout(() => box.remove(), 15000);
  }

  /* ============================================================
   * C. 净化：规则 / 剧场 / 拾取 / 面板
   * ========================================================== */

  const RULES = [
    /* ---- 广告与推广 ---- */
    {
      id: 'push-attr', group: '广告与推广', default: true,
      name: '全站推广位（属性标记）',
      desc: '按 data-pos="push/*" 与 data-eid="click/push*" 识别，覆盖首页、分类页、直播间',
      css: '[data-pos^="push/"],[data-eid^="click/push"],.sidebar-banner'
    },
    {
      id: 'home-banner', group: '广告与推广', default: true,
      name: '首页广告横幅与背投',
      desc: '#J_adBnM 中部大图、#banner 顶部条、左右背投广告',
      css: '#J_adBnM,#banner,.left-banner,.right-banner'
    },
    {
      id: 'cate-adx', group: '广告与推广', default: true,
      name: '分类页广告位与电视VIP区',
      desc: '#J_listAdx 广告容器、电视 VIP 推广区',
      css: '#J_listAdx,.list-adx,#J_liveTvVipArea,.box-tv-vip-area'
    },
    {
      id: 'room-hd-banner', group: '广告与推广', default: true,
      name: '直播间头部广告条',
      desc: '房间标题下方的横条广告与商务游戏位',
      css: '.room-hd-banner,#room-hd-banner,.room-business-game'
    },

    /* ---- 礼物与浮层 ---- */
    {
      id: 'gift-fx', group: '礼物与浮层', default: true,
      name: '播放器礼物特效',
      desc: '关闭礼物飘屏动画层，不影响弹幕与画面',
      css: '.room-player-gift-placeholder'
    },
    {
      id: 'chest', group: '礼物与浮层', default: true,
      name: '宝箱 / 抽奖浮层',
      desc: '右下角宝箱与抽奖提示',
      css: '#J_treasureChestContainer,.treasureChestContainer'
    },
    {
      id: 'stage', group: '礼物与浮层', default: true,
      name: '大主播推荐舞台',
      desc: '切房间时弹出的推荐位',
      css: '#J_bigStreamerStage,.bigStreamerStage'
    },
    {
      id: 'guide', group: '礼物与浮层', default: true,
      name: '引导提示与公告浮条',
      desc: '玩法引导、防骗公告、开播引导',
      css: '.speech-guide,.wrap-guide,.wrap-notice,.guide-playbill'
    },

    /* ---- 信息区整理 ---- */
    {
      id: 'left-nav', group: '信息区整理', default: true,
      name: '左侧导航栏（连留白一起收起）',
      desc: '隐藏整条侧栏，并收回主内容为它预留的 240px 左边距',
      css: '.mod-sidebar',
      raw: '.main-wrap{padding-left:0!important}'
    },
    {
      id: 'rank', group: '信息区整理', default: false,
      name: '直播间榜单',
      desc: '粉丝榜、贵族榜、周榜 Tab 与列表，保留聊天区',
      css: '.room-weeklyRankList,.room-sidebar-tab'
    },
    {
      id: 'sidebar', group: '信息区整理', default: false,
      name: '直播间整个右侧栏',
      desc: '连同聊天一起隐藏。慎用',
      css: '.room-sidebar'
    },
    {
      id: 'youlike', group: '信息区整理', default: true,
      name: '直播间「猜你喜欢」',
      desc: '播放器下方推荐主播',
      css: '.room-youlike'
    },
    {
      id: 'entrance', group: '信息区整理', default: true,
      name: '节目单推广入口',
      desc: '侧栏节目单与展开箭头',
      css: '.entrance-expand,.entrance-programList,.entrance-programList-guide'
    },
    {
      id: 'moments', group: '信息区整理', default: true,
      name: '主播动态',
      desc: '侧栏动态模块',
      css: '.room-moments'
    }
  ];

  const RULE_MAP = RULES.reduce((m, r) => (m[r.id] = r, m), {});

  const sanitizeCfg = (raw) => ({ chatOpacity: clamp(raw && raw.chatOpacity, 0.2, 1, 1) });

  let ruleState = store.get(KEY.rules, {}) || {};
  let cfg = sanitizeCfg(store.get(KEY.cfg, {}));

  const ruleOn = (id) => {
    const r = RULE_MAP[id];
    if (!r) return false;
    return Object.prototype.hasOwnProperty.call(ruleState, id) ? !!ruleState[id] : !!r.default;
  };

  function getCustom() {
    const v = store.get(KEY.custom, []);
    if (!Array.isArray(v)) return [];
    const ok = v.filter(x => x && validSel(x.sel));
    // 过滤结果回写一次，否则非法选择器既不渲染也无法删除，成了幽灵项
    if (ok.length !== v.length) store.set(KEY.custom, ok);
    return ok;
  }

  function setRule(id, on) {
    const r = RULE_MAP[id];
    if (!r) return;
    ruleState = store.get(KEY.rules, {}) || {};   // 写前取最新，缓解多标签互相覆盖
    if (!!on === !!r.default) delete ruleState[id];
    else ruleState[id] = !!on;
    store.set(KEY.rules, ruleState);
    applyCSS();
  }

  /* ---------- 样式注入 ---------- */

  const HIDE = '{display:none!important}';
  let csStyleEl = null;

  const STATIC_CSS = [
    /* 剧场模式：保留链上节点，隐藏旁支 */
    '.hyc-th-hide{display:none!important}',
    '.hyc-th-target{position:fixed!important;left:0!important;top:0!important;',
    'width:100vw!important;height:100vh!important;margin:0!important;',
    'z-index:2147482000!important;background:#000!important}',
    '.hyc-th-target #liveRoomObj,.hyc-th-target .room-player,',
    '.hyc-th-target .room-player-main,.hyc-th-target .room-player-wrap{',
    'width:100%!important;height:100%!important}',
    'html.hyc-th-on,html.hyc-th-on body{overflow:hidden!important}',

    /* 拾取高亮框 */
    '#hyc-pickbox{position:fixed;z-index:2147483600;pointer-events:none;',
    'border:1px solid #ffd43b;background:rgba(255,212,59,.12);',
    'border-radius:3px;display:none}',
    '#hyc-picktag{position:fixed;z-index:2147483601;pointer-events:none;',
    'background:#1b1d22;color:#ffd43b;font:12px/1.5 Consolas,Menlo,monospace;',
    'padding:3px 8px;border-radius:4px;display:none;max-width:60vw;',
    'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
    'box-shadow:0 2px 10px rgba(0,0,0,.5)}',
    'html.hyc-picking,html.hyc-picking *{cursor:crosshair!important}'
  ].join('');

  function buildCss() {
    const parts = [];
    for (const r of RULES) {
      if (!ruleOn(r.id)) continue;
      if (r.raw) parts.push(r.raw);
      if (r.css) parts.push(r.css + HIDE);
    }
    // 每条自定义选择器独立成规则：坏一条不连坐
    for (const c of getCustom()) parts.push(c.sel + HIDE);
    parts.push('.chat-room__list{opacity:' + cfg.chatOpacity + '!important}');
    parts.push(loginCss());
    parts.push(STATIC_CSS);
    return parts.join('\n');
  }

  // skipPanel：滑块拖动这类高频更新只重写样式，不重建面板 DOM
  function applyCSS(skipPanel) {
    try {
      if (!csStyleEl || !csStyleEl.isConnected) {
        const root = document.head || document.documentElement;
        if (!root) return;
        csStyleEl = document.createElement('style');
        csStyleEl.id = 'hyc-style';
        root.appendChild(csStyleEl);
      }
      csStyleEl.textContent = buildCss();
    } catch (e) { return; }   // 根节点未建立，交由 boot 重试
    if (IS_TOP && !skipPanel) syncPanel();
  }

  /* ---------- 剧场模式 ---------- */

  let theaterOn = false;

  function enterTheater() {
    if (theaterOn) return;
    const target = document.getElementById('J_playerMain') ||
      document.querySelector('.room-player-wrap') ||
      document.querySelector('#liveRoomObj');
    if (!target) { toast('当前页面没有找到播放器容器'); return; }

    let node = target, guard = 0;
    while (node && node !== document.body && guard++ < 20) {
      const p = node.parentElement;
      if (!p) break;
      for (const sib of p.children) {
        if (sib !== node && sib.id !== 'hyc-host') sib.classList.add('hyc-th-hide');
      }
      node = p;
    }
    target.classList.add('hyc-th-target');
    document.documentElement.classList.add('hyc-th-on');
    theaterOn = true;
    syncPanel();
    // 容器尺寸变了要通知播放器重新布局，否则可能等到窗口变化才铺满
    setTimeout(() => { try { window.dispatchEvent(new Event('resize')); } catch (e) { /* 忽略 */ } }, 60);
    toast('剧场模式已开启 · 再按一次快捷键退出');
  }

  function exitTheater() {
    if (!theaterOn) return;
    document.querySelectorAll('.hyc-th-hide').forEach(el => el.classList.remove('hyc-th-hide'));
    document.querySelectorAll('.hyc-th-target').forEach(el => el.classList.remove('hyc-th-target'));
    document.documentElement.classList.remove('hyc-th-on');
    theaterOn = false;
    syncPanel();
    toast('已退出剧场模式');
  }

  const toggleTheater = () => (theaterOn ? exitTheater() : enterTheater());

  /* ---------- 选择器生成：候选打分，取「命中少且短」 ---------- */

  function isStableClass(c) {
    if (!c || c.length < 3 || c.length > 40) return false;
    if (/^hyc-/i.test(c)) return false;                       // 脚本自己的类
    if (/^J_/i.test(c) || /^js-/i.test(c) || /^j_/i.test(c)) return false;  // JS 钩子
    if (/\d{3,}/.test(c)) return false;                       // 构建哈希
    if (!/[a-zA-Z]{3,}/.test(c)) return false;
    return true;
  }

  function structPath(el) {
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && parts.length < 6) {
      if (n.id && isStableClass(n.id)) { parts.unshift('#' + CSS.escape(n.id)); break; }
      let s = n.tagName.toLowerCase();
      const cls = Array.from(n.classList).filter(isStableClass);
      if (cls.length) s += '.' + CSS.escape(cls[0]);
      const p = n.parentElement;
      if (p) {
        const same = Array.from(p.children).filter(c => c.tagName === n.tagName);
        if (same.length > 1) s += ':nth-of-type(' + (same.indexOf(n) + 1) + ')';
      }
      parts.unshift(s);
      n = n.parentElement;
    }
    return parts.join('>');
  }

  function buildSelector(el) {
    const cands = [];
    if (el.id && isStableClass(el.id) && el.id.length < 40) cands.push('#' + CSS.escape(el.id));
    const cls = Array.from(el.classList).filter(isStableClass);
    if (cls.length) {
      cands.push(el.tagName.toLowerCase() + '.' + cls.slice(0, 2).map(c => CSS.escape(c)).join('.'));
      cands.push('.' + CSS.escape(cls[0]));
    }
    cands.push(structPath(el));

    const scored = cands.map(sel => {
      let n = -1;
      try { n = document.querySelectorAll(sel).length; } catch (e) { n = -1; }
      return { sel, n, len: sel.length };
    }).filter(c => c.n > 0);

    if (!scored.length) return { sel: null, n: 0 };
    const usable = scored.filter(c => c.n <= 80);
    const pool = usable.length ? usable : scored.sort((a, b) => a.n - b.n).slice(0, 1);
    pool.sort((a, b) => a.len - b.len);
    return { sel: pool[0].sel, n: pool[0].n };
  }

  /* ---------- 拾取模式 ---------- */

  let picking = false, pickBox = null, pickTag = null, pending = null, moveRaf = 0;

  function ensurePickNodes() {
    if (pickBox && pickBox.isConnected) return;
    pickBox = document.createElement('div');
    pickBox.id = 'hyc-pickbox';
    pickTag = document.createElement('div');
    pickTag.id = 'hyc-picktag';
    document.documentElement.append(pickBox, pickTag);
  }

  function onPickMove(e) {
    if (!picking || moveRaf) return;
    const el = e.target;
    moveRaf = requestAnimationFrame(() => {          // rAF 节流
      moveRaf = 0;
      if (!picking || !el || el.nodeType !== 1) return;
      if (el.id === 'hyc-pickbox' || el.id === 'hyc-picktag') return;
      if (el.closest && el.closest('#hyc-host')) return;

      const r = el.getBoundingClientRect();
      pickBox.style.display = 'block';
      pickBox.style.left = r.left + 'px';
      pickBox.style.top = r.top + 'px';
      pickBox.style.width = r.width + 'px';
      pickBox.style.height = r.height + 'px';

      const c = buildSelector(el);
      pickTag.style.display = 'block';
      pickTag.textContent = (c.sel || '无稳定选择器') + '  ·  命中 ' + c.n + ' 个';
      pickTag.style.left = Math.max(4, r.left) + 'px';
      pickTag.style.top = (r.top > 26 ? r.top - 26 : r.bottom + 4) + 'px';
    });
  }

  function onPickBlock(e) {
    if (!picking) return;
    e.preventDefault();
    e.stopPropagation();
  }

  function onPickClick(e) {
    if (!picking) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.target;
    if (!el || el.nodeType !== 1) return;
    if (el.closest && el.closest('#hyc-host')) return;

    if (el === document.body || el === document.documentElement) {
      toast('已忽略：不能屏蔽页面根节点');
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width * rect.height > window.innerWidth * window.innerHeight * 0.7) {
      toast('已忽略：该元素占据画面 70% 以上，建议点更小的子元素');
      return;
    }

    const c = buildSelector(el);
    if (!c.sel) { toast('该元素没有可用的稳定选择器，请试它的父级'); return; }
    pending = c;
    stopPick(true);
    if (IS_TOP) openPanelPending(c);
  }

  function onPickKey(e) {
    if (e.key === 'Escape') { stopPick(); toast('已退出拾取模式'); }
  }

  function startPick() {
    if (picking) return;
    picking = true;
    ensurePickNodes();
    document.documentElement.classList.add('hyc-picking');
    window.addEventListener('mousemove', onPickMove, true);
    window.addEventListener('click', onPickClick, true);
    window.addEventListener('keydown', onPickKey, true);
    for (const t of ['pointerdown', 'mousedown', 'mouseup']) window.addEventListener(t, onPickBlock, true);
    toast('拾取模式：点击要隐藏的元素，Esc 退出');
  }

  function stopPick(silent) {
    picking = false;
    document.documentElement.classList.remove('hyc-picking');
    window.removeEventListener('mousemove', onPickMove, true);
    window.removeEventListener('click', onPickClick, true);
    window.removeEventListener('keydown', onPickKey, true);
    for (const t of ['pointerdown', 'mousedown', 'mouseup']) window.removeEventListener(t, onPickBlock, true);
    if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
    if (pickBox) pickBox.style.display = 'none';
    if (pickTag) pickTag.style.display = 'none';
    if (!silent) pending = null;
  }

  function addCustom(sel, note) {
    if (!validSel(sel)) { toast('选择器非法，未加入'); return; }
    const list = getCustom();
    if (list.some(c => c.sel === sel)) { toast('该规则已存在'); return; }
    list.push({ sel, note: note || '', t: Date.now() });
    store.set(KEY.custom, list);
    applyCSS();
  }

  /* ---------- 设置面板（Shadow DOM 隔离） ---------- */

  const PANEL_CSS = `
  :host{all:initial}
  *{box-sizing:border-box;margin:0;padding:0;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
  .wrap{position:fixed;inset:0;pointer-events:none;z-index:2147483000}

  .fab{position:absolute;right:16px;bottom:120px;width:42px;height:42px;
    border-radius:50%;background:rgba(28,31,38,.94);color:#ffd43b;
    border:1px solid rgba(255,255,255,.14);cursor:pointer;
    display:flex;align-items:center;justify-content:center;font-size:19px;
    box-shadow:0 4px 18px rgba(0,0,0,.45);pointer-events:auto;
    transition:transform .15s ease,background .15s ease;user-select:none}
  .fab:hover{transform:scale(1.08);background:rgba(40,44,54,.98)}

  .panel{position:absolute;right:16px;bottom:172px;width:352px;
    max-height:min(76vh,660px);background:#1b1d23;color:#e7e9ee;
    border:1px solid rgba(255,255,255,.1);border-radius:12px;
    box-shadow:0 18px 48px rgba(0,0,0,.6);pointer-events:auto;
    display:none;flex-direction:column;overflow:hidden;font-size:13px}
  .panel.on{display:flex}

  .ph{display:flex;align-items:center;gap:8px;padding:12px 14px;
    border-bottom:1px solid rgba(255,255,255,.08);flex:none}
  .ph b{font-size:13.5px;letter-spacing:.3px}
  .ph .ver{font-size:11px;color:#7a808c;margin-left:auto}
  .ph .x{cursor:pointer;color:#8b919c;font-style:normal;font-size:15px;
    padding:0 2px;line-height:1}
  .ph .x:hover{color:#e7e9ee}

  .body{overflow-y:auto;padding:6px 0 10px;flex:1}
  .body::-webkit-scrollbar{width:8px}
  .body::-webkit-scrollbar-thumb{background:#3a3f4a;border-radius:4px}

  .grp{padding:10px 14px 5px;font-size:11px;color:#8b919c;
    letter-spacing:.6px;font-weight:600}

  .row{display:flex;align-items:flex-start;gap:9px;padding:7px 14px;
    cursor:pointer;line-height:1.45}
  .row:hover{background:rgba(255,255,255,.045)}
  .ck{flex:none;width:16px;height:16px;margin-top:1px;border-radius:4px;
    border:1.5px solid #4a505c;background:transparent;cursor:pointer;
    position:relative;transition:all .12s}
  .row.on .ck{background:#ffd43b;border-color:#ffd43b}
  .row.on .ck::after{content:"";position:absolute;left:4.5px;top:1px;
    width:4px;height:8px;border:solid #1b1d23;border-width:0 2px 2px 0;
    transform:rotate(42deg)}
  .tx{flex:1;min-width:0}
  .tx .n{display:block;color:#dfe2e8}
  .tx .d{display:block;font-size:11.5px;color:#7e8490;margin-top:2px}

  .del{flex:none;color:#6e7480;cursor:pointer;font-size:14px;padding:0 2px;
    line-height:1.2;visibility:hidden}
  .row:hover .del{visibility:visible}
  .del:hover{color:#ff6b6b}

  .sect{padding:11px 14px 4px;border-top:1px solid rgba(255,255,255,.08);
    margin-top:6px}
  .sect .lab{font-size:11.5px;color:#8b919c;margin-bottom:6px;
    display:flex;justify-content:space-between}
  .slider{width:100%;-webkit-appearance:none;height:4px;border-radius:2px;
    background:#3a3f4a;outline:none}
  .slider::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;
    border-radius:50%;background:#ffd43b;cursor:pointer;border:none}

  .acts{display:flex;gap:8px;padding:8px 14px 0;flex-wrap:wrap}
  .btn{flex:1;min-width:88px;padding:7px 8px;border-radius:7px;cursor:pointer;
    background:#2a2e37;color:#d5d9e0;border:1px solid rgba(255,255,255,.08);
    font-size:12px;text-align:center;transition:background .12s}
  .btn:hover{background:#343946}
  .btn.warn{color:#ff9b9b}
  .btn.pri{background:#ffd43b;color:#1b1d23;border-color:#ffd43b;font-weight:600}
  .btn.pri:hover{background:#ffe066}

  .ft{padding:0 14px 12px;flex:none}
  .hint{font-size:11px;color:#6e7480;padding:8px 14px 0;line-height:1.6}

  .pickbar{position:absolute;right:16px;bottom:172px;width:352px;
    background:#23272f;border:1px solid #ffd43b;border-radius:10px;
    padding:12px 14px;pointer-events:auto;display:none;
    box-shadow:0 14px 40px rgba(0,0,0,.6)}
  .pickbar.on{display:block}
  .pickbar .sel{font:12px/1.5 Consolas,Menlo,monospace;color:#ffd43b;
    word-break:break-all;background:#171a1f;padding:6px 8px;border-radius:5px;
    margin:6px 0 10px}
  .pickbar .cnt{font-size:11.5px;color:#9aa0ac}

  .toast{position:absolute;left:50%;bottom:40px;transform:translateX(-50%);
    background:rgba(24,26,32,.96);color:#e7e9ee;padding:9px 18px;
    border-radius:8px;font-size:12.5px;pointer-events:none;
    border:1px solid rgba(255,255,255,.1);opacity:0;
    transition:opacity .2s,transform .2s;white-space:nowrap}
  .toast.on{opacity:1;transform:translateX(-50%) translateY(-6px)}
  `;

  let host = null, shadow = null, panelEl = null, pickbarEl = null, toastEl = null;
  let toastTimer = null;

  function toast(msg) {
    if (!IS_TOP || !shadow) { log(msg); return; }
    toastEl.textContent = msg;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('on'), 2200);
  }

  function buildUI() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'hyc-host';
    shadow = host.attachShadow({ mode: 'open' });

    const st = document.createElement('style');
    st.textContent = PANEL_CSS;
    shadow.appendChild(st);

    const wrap = document.createElement('div');
    wrap.className = 'wrap';
    wrap.innerHTML = [
      '<div class="fab" title="虎牙三合一 设置">⚙</div>',
      '<div class="panel">',
      '  <div class="ph"><b>虎牙三合一</b><span class="ver">v' + VERSION + '</span><i class="x">✕</i></div>',
      '  <div class="body"></div>',
      '  <div class="ft">',
      '    <div class="sect"><div class="lab"><span>聊天区不透明度</span><span class="opv"></span></div>',
      '    <input class="slider" type="range" min="20" max="100" step="5"></div>',
      '    <div class="acts">',
      '      <div class="btn" data-act="pick">拾取屏蔽</div>',
      '      <div class="btn" data-act="theater">全屏剧场</div>',
      '    </div>',
      '    <div class="acts">',
      '      <div class="btn" data-act="export">导出</div>',
      '      <div class="btn" data-act="import">导入</div>',
      '      <div class="btn warn" data-act="reset">重置</div>',
      '    </div>',
      '    <div class="hint">快捷键：Alt+Shift+P 拾取 · Alt+Shift+F 全屏 · Alt+Shift+C 面板<br>脚本菜单里还有画质与卡片右键的开关</div>',
      '  </div>',
      '</div>',
      '<div class="pickbar">',
      '  <div class="cnt"></div>',
      '  <div class="sel"></div>',
      '  <div class="acts">',
      '    <div class="btn pri" data-act="padd">加入屏蔽</div>',
      '    <div class="btn" data-act="pcancel">取消</div>',
      '  </div>',
      '</div>',
      '<div class="toast"></div>'
    ].join('');
    shadow.appendChild(wrap);

    panelEl = shadow.querySelector('.panel');
    pickbarEl = shadow.querySelector('.pickbar');
    toastEl = shadow.querySelector('.toast');

    shadow.querySelector('.fab').addEventListener('click', () => panelEl.classList.toggle('on'));
    shadow.querySelector('.ph .x').addEventListener('click', () => panelEl.classList.remove('on'));
    shadow.querySelectorAll('[data-act]').forEach(btn => {
      btn.addEventListener('click', () => handleAct(btn.dataset.act));
    });

    const slider = shadow.querySelector('.slider');
    const opv = shadow.querySelector('.opv');
    slider.addEventListener('input', () => {
      cfg = sanitizeCfg({ chatOpacity: Number(slider.value) / 100 });
      store.set(KEY.cfg, cfg);
      applyCSS(true);                       // 不重建面板，否则拖动时整块 body 反复重绘
      if (opv) opv.textContent = slider.value + '%';
    });

    document.body.appendChild(host);
    syncPanel();
  }

  function handleAct(act) {
    if (act === 'pick') { panelEl.classList.remove('on'); startPick(); }
    else if (act === 'theater') { panelEl.classList.remove('on'); toggleTheater(); }
    else if (act === 'export') doExport();
    else if (act === 'import') doImport();
    else if (act === 'reset') doReset();
    else if (act === 'padd') {
      if (pending && pending.sel) {
        addCustom(pending.sel, '拾取于 ' + location.pathname);
        toast('已屏蔽，命中 ' + pending.n + ' 个元素');
      }
      pending = null;
      pickbarEl.classList.remove('on');
    } else if (act === 'pcancel') {
      pending = null;
      pickbarEl.classList.remove('on');
    }
  }

  function openPanelPending(c) {
    if (!panelEl) return;
    panelEl.classList.remove('on');
    pickbarEl.classList.add('on');
    pickbarEl.querySelector('.cnt').textContent = '将隐藏 ' + c.n + ' 个元素';
    pickbarEl.querySelector('.sel').textContent = c.sel;
  }

  const modRow = (id, name, desc, on) =>
    '<div class="row' + (on ? ' on' : '') + '" data-mod="' + id + '">' +
    '<i class="ck"></i><span class="tx"><span class="n">' + esc(name) +
    '</span><span class="d">' + esc(desc) + '</span></span></div>';

  function renderBody() {
    if (!panelEl) return;
    const body = panelEl.querySelector('.body');
    const custom = getCustom();
    let html = '';
    let lastGroup = '';

    for (const r of RULES) {
      if (r.group !== lastGroup) {
        html += '<div class="grp">' + esc(r.group) + '</div>';
        lastGroup = r.group;
      }
      html += '<div class="row' + (ruleOn(r.id) ? ' on' : '') + '" data-rule="' + r.id + '">' +
        '<i class="ck"></i><span class="tx"><span class="n">' + esc(r.name) +
        '</span><span class="d">' + esc(r.desc) + '</span></span></div>';
    }

    if (custom.length) {
      html += '<div class="grp">自定义屏蔽 · ' + custom.length + '</div>';
      custom.forEach((c, i) => {
        html += '<div class="row on" data-custom="' + i + '">' +
          '<i class="ck"></i><span class="tx"><span class="n">' +
          esc(c.sel.length > 52 ? c.sel.slice(0, 52) + '…' : c.sel) +
          '</span><span class="d">' + esc(c.note || '') + '</span></span>' +
          '<i class="del" data-del="' + i + '" title="删除">✕</i></div>';
      });
    }

    /* 另外两个模块的开关，并入同一面板 */
    html += '<div class="grp">本脚本其他模块</div>';
    html += modRow('quality', '免登录高画质（10M 以内）',
      '自动切到 10M 以内的最高档，解除清晰度菜单的登录限制；手动选过画质后不再干预', qualityAuto);
    html += modRow('link', '卡片右键 → 直播间链接',
      '封面、标题、信息条上右键可「新标签页打开 / 复制链接」', linkEnabled);

    body.innerHTML = html;

    body.querySelectorAll('[data-rule]').forEach(row => {
      row.addEventListener('click', () => setRule(row.dataset.rule, !ruleOn(row.dataset.rule)));
    });

    body.querySelectorAll('[data-del]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const list = getCustom();
        list.splice(Number(el.dataset.del), 1);
        store.set(KEY.custom, list);
        applyCSS();          // applyCSS → syncPanel → renderBody，无需再手动渲染
      });
    });

    body.querySelectorAll('[data-mod]').forEach(row => {
      row.addEventListener('click', () => {
        if (row.dataset.mod === 'quality') setQualityAuto(!qualityAuto);
        else if (row.dataset.mod === 'link') setLinkEnabled(!linkEnabled);
      });
    });
  }

  function syncPanel() {
    if (!shadow || !panelEl) return;
    const pct = Math.round(cfg.chatOpacity * 100);
    const slider = shadow.querySelector('.slider');
    if (slider) slider.value = String(pct);
    const opv = shadow.querySelector('.opv');
    if (opv) opv.textContent = pct + '%';
    renderBody();
  }

  /* ---------- 配置导出 / 导入 / 重置 ---------- */

  function doExport() {
    const data = { v: VERSION, rules: ruleState, custom: getCustom(), cfg, auto: qualityAuto, link: linkEnabled };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'huya-3in1-config.json';
    document.body.appendChild(a);        // Firefox 需要节点在文档内才触发下载
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    toast('配置已导出到下载目录');
  }

  function doImport() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,application/json';
    inp.addEventListener('change', () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const d = JSON.parse(String(rd.result));
          // 逐项消毒：只收已知规则的布尔、合法选择器、范围内数值
          if (d.rules && typeof d.rules === 'object' && !Array.isArray(d.rules)) {
            ruleState = {};
            for (const id of Object.keys(d.rules)) {
              const v = d.rules[id];
              if (!RULE_MAP[id] || typeof v !== 'boolean') continue;   // 只认布尔
              if (v === !!RULE_MAP[id].default) continue;
              ruleState[id] = v;
            }
            store.set(KEY.rules, ruleState);
          }
          if (Array.isArray(d.custom)) {
            store.set(KEY.custom, d.custom.filter(x => x && validSel(x.sel)));
          }
          if (d.cfg && typeof d.cfg === 'object') {
            cfg = sanitizeCfg(d.cfg);
            store.set(KEY.cfg, cfg);
          }
          // 两个模块开关也一并恢复，否则面板里显示开、实际状态是旧的
          if (typeof d.auto === 'boolean' && d.auto !== qualityAuto) {
            qualityAuto = d.auto;
            store.set(KEY.auto, qualityAuto);
            if (qualityAuto) { qDone = false; qTries = 0; qRoomPath = ''; qEnterRoom(); }
            else qStopAuto();
          }
          if (typeof d.link === 'boolean' && d.link !== linkEnabled) {
            linkEnabled = d.link;
            store.set(KEY.link, linkEnabled);
            if (linkEnabled) lcTurnOn(); else lcTurnOff();
          }
          applyCSS();
          toast('配置已导入');
        } catch (e) {
          toast('导入失败：文件格式不正确');
        }
      };
      rd.readAsText(f);
    });
    inp.click();
  }

  function doReset() {
    if (!window.confirm('将清除全部自定义屏蔽与开关状态，恢复到默认配置。继续？')) return;
    ruleState = {};
    cfg = { chatOpacity: 1 };
    store.set(KEY.rules, {});
    store.set(KEY.custom, []);
    store.set(KEY.cfg, cfg);

    // 两个模块开关也回默认：画质自动开、卡片右键开
    store.set(KEY.auto, true);
    qualityAuto = true;
    qUserOwns = false; qDone = false; qTries = 0;
    qRoomPath = ''; qEnterRoom();

    store.set(KEY.link, true);
    if (!linkEnabled) { linkEnabled = true; lcTurnOn(); }

    applyCSS();          // → syncPanel → renderBody，无需再手动同步
    toast('已恢复默认配置');
  }

  /* ---------- 快捷键 ---------- */

  function bindHotkeys() {
    const inField = (el) => {
      if (!el) return false;
      return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable;
    };
    window.addEventListener('keydown', (e) => {
      if (!e.altKey || !e.shiftKey) return;
      if (inField(document.activeElement) && e.code !== 'KeyC') return;
      if (e.code === 'KeyP') { e.preventDefault(); startPick(); }
      else if (e.code === 'KeyF') { e.preventDefault(); toggleTheater(); }
      else if (e.code === 'KeyC') { e.preventDefault(); if (panelEl) panelEl.classList.toggle('on'); }
    }, true);
  }

  /* ============================================================
   * 菜单（按模块前缀分组）
   * ========================================================== */

  function bindMenu() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    const reg = (label, fn) => { try { GM_registerMenuCommand(label, fn); } catch (e) { /* 忽略 */ } };

    reg('画质：切换「自动高画质（10M 以内）」开关', () => setQualityAuto(!qualityAuto));
    reg('画质：重新获取匿名身份（自动刷新）', qRefetchIdentity);

    reg('登录：切换登录屏蔽（本次会话，仅在点登录仍被压住时使用）', () => {
      loginPaused = !loginPaused;
      loginApply();
      toast(loginPaused ? '已关闭登录屏蔽（刷新页面后恢复）' : '已恢复登录屏蔽');
    });

    reg('卡片：开启「右键指向直播间」', () => setLinkEnabled(true));
    reg('卡片：关闭「右键指向直播间」', () => setLinkEnabled(false));

    reg('净化：拾取模式（Alt+Shift+P）', () => startPick());
    reg('净化：剧场模式（Alt+Shift+F）', () => toggleTheater());
    reg('净化：打开设置面板', () => {
      if (!shadow) buildUI();
      if (panelEl) panelEl.classList.toggle('on');
    });

    // 排障工具放在菜单末尾，不占常用位置
    reg('诊断本页（卡片右键状态）', linkDiagnose);
  }

  /* ============================================================
   * 启动
   * ========================================================== */

  // A 画质：必须最早执行（写 cookie、劫持 hyPlayerConfig）
  qEnsureLogin();
  qRepairArm();

  // 自动切档只在直播间页启动；从别的页面 SPA 进房、站内换房都由 boot 里的自检补调用
  qEnterRoom();

  /* ------------------------------------------------------------
   * 登录弹窗屏蔽（v3.4.0）
   *
   * 实测（2026-12）：登录框是 body 下的 #HUYA-UDBSdkLgn（内含 mask / box / iframe），
   * 虎牙显示 = 写内联 display:block，关闭 = 写内联 display:none。
   * 旧版接管 closeUdbLogin 后从不调用原函数 → 只要弹出来就关不掉；
   * 且抑制只看新增节点 + 60 秒清扫，之后虎牙再次弹出（只改 display）就压不住。
   *
   * 现在：屏蔽是 CSS 常驻规则（见 loginCss），html 上没有放行类就一律 display:none，
   * 不依赖监听和定时器，任何时刻自动弹出的登录框都会被压掉。
   * 用户自己点「登录」→ 加放行类，登录框正常显示，虎牙原生关闭生效；
   * 关闭后（节点变回不可见）自动撤类，屏蔽立即恢复。
   * ------------------------------------------------------------ */
  let loginTimer = 0, loginShown = false;

  function loginApply() {
    const root = document.documentElement;
    if (!root) return;
    root.classList.toggle(LOGIN_OPEN, loginPaused || loginIntent);
  }

  const LOGIN_BTN = '#J_duyaHeaderRight a[class*="LoginHd"],#J_duyaHeaderRight [class*="LoginHd"] a';
  // 播放器区域内的点击一律不当成登录意图：切画质等操作会经过这里，放行会让虎牙按未登录限码率
  const PLAYER_ZONE = '#J_playerMain,#playerMain,.room-player-wrap,.room-player,#HUYA-UDBSdkLgn,#hyc-host';

  function isLoginTrigger(t) {
    if (!t || t.nodeType !== 1 || !t.closest) return false;
    if (t.closest(LOGIN_BTN)) return true;
    if (t.closest(PLAYER_ZONE)) return false;
    // 兜底：播放器之外、文字就是「登录」的小元素
    return (t.textContent || '').trim() === '登录' && t.children.length <= 2;
  }

  // 登录框可见性：必须看计算样式。虎牙初始是样式表隐藏（内联 style 是 null），
  // 只认内联 display 会导致「点了登录但没弹出来」时兜底失效、屏蔽一直停在放行状态。
  function loginVisible(n) {
    if (!n) return false;
    try { return getComputedStyle(n).display !== 'none'; } catch (e) { return false; }
  }

  function loginStopWatch(reason) {
    if (loginTimer) { clearInterval(loginTimer); loginTimer = 0; }
    loginIntent = false;
    loginShown = false;
    loginApply();
    if (reason) log(reason);
  }

  // 放行后盯着弹层的可见性：显示过一次再变不可见 = 用户自己关掉了；一直没出现 = 收回放行
  function loginWatchClose() {
    if (loginTimer) clearInterval(loginTimer);
    loginShown = false;
    const t0 = Date.now();
    loginTimer = setInterval(() => {
      if (loginVisible(document.getElementById('HUYA-UDBSdkLgn'))) { loginShown = true; return; }
      if (loginShown) { loginStopWatch('登录框已关闭，恢复屏蔽'); return; }
      if (Date.now() - t0 > 8000) loginStopWatch('登录框未出现，收回放行');
    }, 250);
    if (loginVisible(document.getElementById('HUYA-UDBSdkLgn'))) loginShown = true;
  }

  // 画质「手动选过就交还控制权」和登录放行共用一个捕获阶段监听，少挂一个全局 listener
  document.addEventListener('click', e => {
    const t = e.target;
    if (!t || !t.closest) return;

    // 碰到清晰度菜单（打开它、或者直接点某一档）就先补一次解锁：
    // 线路切换后菜单会被重建成锁定态，此刻解锁才赶得上这次点击
    if (t.closest('[class*="videotype"]')) qSweepNow();

    // 用户自己点了清晰度档位 → 永久停止自动切换
    if (!qSelfClick && !qUserOwns) {
      const li = t.closest('li');
      if (li && li.closest('.player-videotype-list, [class*="videotype"]')) {
        qUserOwns = true;
        qStopAuto('检测到手动选择画质，停止自动切换');
        // 连默认码率的兜底修补也停掉，避免切线路重建实例时又被拉回上限档
        if (qRepair) { clearInterval(qRepair); qRepair = null; }
        return;
      }
    }

    // 用户自己点了登录入口 → 本次放行
    if (loginIntent || loginPaused) return;
    if (!isLoginTrigger(t)) return;
    loginIntent = true;
    loginApply();
    loginWatchClose();
    log('检测到主动点击登录，本次放行登录框');
  }, true);

  // 未登录观看时长心跳置负，使倒计时判定失效
  try { localStorage.setItem('roomHeartbeat', '-Infinity'); } catch (e) { /* 忽略 */ }

  // B 卡片右键：样式只在「功能开启 + 当前是卡片页」时注入，逻辑等 DOM 就绪
  if (linkEnabled) {
    if (isCardPage()) { try { lcEnsureStyle(); } catch (e) { /* 根节点未就绪 */ } }
    ready(lcTurnOn);
  }

  // C 净化：样式尽早（防广告闪现），UI 等 body
  applyCSS();

  /* SPA 换页时把临时状态收干净：拾取模式、待确认的拾取结果、画质的接管窗口、卡片观察器。
   * 这些状态原本只在「用户主动操作 / 定时器到期」时才复位，一旦换页就会停在半路。 */
  let navHref = location.href;

  function onNav() {
    if (location.href === navHref) return;
    navHref = location.href;
    if (picking) { stopPick(); log('页面切换，已自动退出拾取模式'); }
    // 拾取已结束但「加入屏蔽 / 取消」还挂在面板上（此时 picking 已是 false，stopPick 管不到）
    if (pending) { pending = null; if (pickbarEl) pickbarEl.classList.remove('on'); }
    qEnterRoom();
    lcSync();
  }

  // 虎牙是 pushState 路由，不触发 popstate/hashchange；1 秒对比一次 URL 是最便宜的可靠信号
  setInterval(onNav, 1000);

  function boot() {
    if (!IS_TOP || document.getElementById('hyc-host')) return;
    if (!document.body) { ready(boot); return; }

    buildUI();
    bindHotkeys();

    // 虎牙是 SPA：路由切换可能移除注入节点，低频自检
    let guardTimer = null;
    const obs = new MutationObserver(() => {
      if (guardTimer) return;
      guardTimer = setTimeout(() => {
        guardTimer = null;
        if (!document.getElementById('hyc-style')) { csStyleEl = null; applyCSS(); }
        if (document.body && !document.getElementById('hyc-host')) {
          host = shadow = panelEl = pickbarEl = toastEl = null;   // 旧引用一并作废
          buildUI();
        }
        if (theaterOn && !document.querySelector('.hyc-th-target')) exitTheater();
        // 站内换页：拾取 / 待确认结果 / 观察器一并复位
        onNav();
        // 站内进房 / 换房：路径变了就重开一次接管窗口（qDone 会被 qEnterRoom 复位）
        qEnterRoom();
      }, 400);
    });
    for (const n of [document.documentElement, document.head, document.body]) {
      if (n) obs.observe(n, { childList: true });
    }
  }

  ready(boot);
  bindMenu();

  log('v' + VERSION + ' 已加载 · 画质' + (qualityAuto ? '开' : '关') +
    ' / 卡片右键' + (linkEnabled ? '开' : '关') + ' / 净化' + (ruleState && Object.keys(ruleState).length ? '已有自定义' : '默认'));
})();
