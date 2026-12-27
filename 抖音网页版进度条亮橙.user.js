// ==UserScript==
// @name         抖音网页版进度条亮橙
// @namespace    https://www.douyin.com/
// @version      1.1.2
// @license      MIT
// @description  把抖音网页版视频播放器的进度条改成亮橙色：已播放段、缓冲段、轨道和滑块
// @author       ONLY LEO
// @match        https://www.douyin.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  var STYLE_ID = 'dy-orange-progress-style';
  var MARK = 'data-dy-orange';

  // 统一配色：想换深浅只改这里
  var ORANGE = {
    from: '#ffb340',
    to: '#ff7a00',
    solid: '#ff9800',
    cache: 'rgba(255, 255, 255, 0.6)',
    track: 'rgba(255, 152, 0, 0.3)'
  };

  var CSS = [
    /* 已播放段：亮橙渐变 */
    '.xgplayer-progress-played,',
    '[class*="progress-played" i],',
    '[class*="progressPlayed"],',
    '[class*="progress_played" i],',
    'xg-mini-progress-played {',
    '  background-color: ' + ORANGE.solid + ' !important;',
    '  background-image: linear-gradient(-90deg, ' + ORANGE.from + ' 0%, ' + ORANGE.to + ' 100%) !important;',
    '}',

    /* 缓冲段：淡白 */
    '.xgplayer-progress-cache,',
    '[class*="progress-cache" i],',
    '[class*="progressCache"],',
    'xg-mini-progress-cache {',
    '  background-color: ' + ORANGE.cache + ' !important;',
    '  background-image: none !important;',
    '}',

    /* 轨道底色 */
    '.xgplayer-progress-inner {',
    '  background-color: ' + ORANGE.track + ' !important;',
    '}',

    /* 滑块 */
    '.xgplayer-progress-btn {',
    '  background: rgba(255, 152, 0, 0.36) !important;',
    '  border-color: rgba(255, 152, 0, 0.2) !important;',
    '  box-shadow: 0 0 2px rgba(255, 122, 0, 0.65) !important;',
    '}',
    '.xgplayer-progress-btn::before {',
    '  background: #ffffff !important;',
    '  box-shadow: 0 0 4px rgba(255, 122, 0, 0.9) !important;',
    '}',
    '.xgplayer-progress-btn.active {',
    '  border-color: rgba(255, 152, 0, 0.28) !important;',
    '}',

    /* 进度条打点 */
    '.xgplayer-progress-dot {',
    '  background-color: #ffe0b0 !important;',
    '}',

    /* 兜底：识别出的红色进度元素 */
    '[data-dy-orange="played"] {',
    '  background-color: ' + ORANGE.solid + ' !important;',
    '  background-image: linear-gradient(-90deg, ' + ORANGE.from + ' 0%, ' + ORANGE.to + ' 100%) !important;',
    '}',
    '[data-dy-orange="dot"] {',
    '  background-color: #ffffff !important;',
    '  background-image: none !important;',
    '  box-shadow: 0 0 4px rgba(255, 122, 0, 0.9) !important;',
    '}'
  ].join('\n');

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function moveStyleToHead() {
    var style = document.getElementById(STYLE_ID);
    if (style && document.head && style.parentNode !== document.head) {
      document.head.appendChild(style);
    }
  }

  // ---- 兜底逻辑：抖音改类名后，按"红色细条 / 红色圆点"识别进度元素 ----
  // 只认偏红的颜色（绿色通道低），避免把脚本自己染的亮橙色当成目标

  function toRgb(color) {
    var m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(color || '');
    return m ? [+m[1], +m[2], +m[3]] : null;
  }

  function isRed(rgb) {
    return !!rgb && rgb[0] >= 180 && rgb[1] <= 110 && rgb[2] <= 120 && rgb[0] - rgb[1] >= 100;
  }

  function isRedPainted(cs) {
    if (isRed(toRgb(cs.backgroundColor))) return true;
    var image = cs.backgroundImage;
    if (!image || image === 'none') return false;
    var colors = image.match(/rgba?\([^)]*\)/g) || [];
    return colors.some(function (c) { return isRed(toRgb(c)); });
  }

  function scan() {
    if (document.visibilityState !== 'visible') return;
    if (!document.querySelector('video')) return;
    var nodes = document.querySelectorAll('[class*="progress" i]:not([' + MARK + '])');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (!isRedPainted(getComputedStyle(el))) continue;
      if (rect.height <= 12 && rect.width >= rect.height * 2) {
        el.setAttribute(MARK, 'played');
      } else if (rect.width <= 28 && rect.height <= 28 && Math.abs(rect.width - rect.height) <= 6) {
        el.setAttribute(MARK, 'dot');
      }
    }
  }

  injectStyle();

  function start() {
    moveStyleToHead();
    scan();
    setInterval(scan, 1500);
    document.addEventListener('play', scan, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
