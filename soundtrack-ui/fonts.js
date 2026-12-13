(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const panel = byId('fontSettingsPanel');
  const input = byId('fontFile');
  const message = byId('fontMessage');
  const controls = panel.querySelectorAll('button:not(#fontClose)');
  const root = getComputedStyle(document.documentElement);
  const defaults = ['--font-b', '--font-d', '--font-m'].map(key =>
    [key, root.getPropertyValue(key).trim()]);
  const ranges = {
    en: 'U+0000-00FF, U+0100-024F, U+2000-206F',
    zh: 'U+2E80-2FFF, U+3000-303F, U+3100-312F, U+31A0-31BF, U+31C0-31EF, U+3400-4DBF, U+4E00-9FFF, U+F900-FAFF, U+FE10-FE1F, U+FE30-FE4F, U+FF00-FFEF, U+20000-323AF'
  };
  let selectedSlot;

  function applyFonts(fonts) {
    const families = [];
    const rules = [];
    for (const slot of ['en', 'zh']) {
      const font = fonts[slot];
      byId(slot + 'FontStatus').textContent = font ? font.name : '默认字体';
      if (!font) continue;
      const family = '"Soundtrack-' + slot + '"';
      families.push(family);
      rules.push(`@font-face {
        font-family: ${family};
        src: url("${font.url}");
        font-display: swap;
        unicode-range: ${ranges[slot]};
      }`);
    }
    let style = byId('soundtrackCustomFonts');
    if (!families.length) {
      style?.remove();
      return;
    }
    if (!style) {
      style = document.createElement('style');
      style.id = 'soundtrackCustomFonts';
      document.head.appendChild(style);
    }
    const overrides = defaults.map(([key, stack]) =>
      `${key}: ${families.join(', ')}, ${stack};`);
    style.textContent = rules.join('\n') + '\n:root {' + overrides.join('\n') + '}';
  }

  async function update(path = '', method = 'GET', body) {
    controls.forEach(button => { button.disabled = true; });
    message.removeAttribute('data-error');
    message.textContent = body ? '正在导入…' : '';
    try {
      const response = await fetch('/api/fonts' + path, { method, body, cache: 'no-store' });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) throw new Error(data?.error || '字体设置请求失败，请重试');
      applyFonts(data);
      if (method !== 'GET') message.textContent = body ? '字体已导入' : '已恢复默认字体';
    } catch (error) {
      message.setAttribute('data-error', '');
      message.textContent = error.message;
    } finally {
      controls.forEach(button => { button.disabled = false; });
    }
  }

  byId('fontSettingsBtn').onclick = () => panel.showModal();
  byId('fontClose').onclick = () => panel.close();
  for (const [slot, label] of [['zh', 'Zh'], ['en', 'En']]) {
    byId('upload' + label + 'Font').onclick = () => {
      selectedSlot = slot;
      input.value = '';
      input.click();
    };
    byId('reset' + label + 'Font').onclick = () => update('/' + slot, 'DELETE');
  }
  input.onchange = () => {
    const file = input.files[0];
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) {
      message.setAttribute('data-error', '');
      message.textContent = '字体文件不能超过 30 MB';
      return;
    }
    const form = new FormData();
    form.append('file', file);
    update('/' + selectedSlot, 'POST', form);
  };
  byId('resetAllFonts').onclick = () => update('/reset', 'POST');
  update();
})();
