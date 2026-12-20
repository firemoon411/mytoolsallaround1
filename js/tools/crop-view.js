/**
 * 图片裁剪 / 批量去边 共用：
 *  - CropView.zoomable：图片区域放大缩小、拖动查看（滚轮 / 双指捏合 / 按钮 / 双击）
 *  - CropView.bgPicker：切换预览背景颜色，方便看清边缘（选择会记住）
 */
(function () {
  const BG_KEY = 'cropPreviewBg';
  const BGS = [
    { v: 'checker', label: '棋盘格', title: '透明部分显示为灰白格子' },
    { v: '#ffffff', label: '白' },
    { v: '#000000', label: '黑' },
    { v: '#808080', label: '灰' },
    { v: '#ff00ff', label: '品红', title: '和大多数图片颜色反差大' },
    { v: '#00c853', label: '绿' }
  ];
  const MAX_PIXEL_SCALE = 32; // 最多放大到 1 个像素占 32 个屏幕像素

  function getBg() {
    try { return localStorage.getItem(BG_KEY) || 'checker'; } catch (e) { return 'checker'; }
  }
  function setBg(v) {
    try { localStorage.setItem(BG_KEY, v); } catch (e) { /* 隐私模式等 */ }
  }

  // 把背景应用到一组元素上
  function applyBg(els, v) {
    els.forEach(el => {
      if (!el) return;
      const checker = v === 'checker';
      el.classList.toggle('crop-checker', checker);
      el.classList.toggle('cv-solid', !checker);
      el.style.background = checker ? '' : v;
    });
  }

  // 在 holder 里生成背景选择按钮；targets() 返回要换背景的元素
  function bgPicker(holder, targets) {
    holder.classList.add('cv-bgs');
    holder.innerHTML = BGS.map(b => `
      <button type="button" class="cv-bg" data-bg="${b.v}" title="${b.title || b.label + '色背景'}">
        <i style="${b.v === 'checker' ? '' : 'background:' + b.v}" class="${b.v === 'checker' ? 'crop-checker' : ''}"></i>${b.label}
      </button>`).join('') + `
      <label class="cv-bg cv-custom" title="自选颜色"><i></i>自选<input type="color" value="#3b82f6"></label>`;
    const picker = holder.querySelector('input[type=color]');
    const custom = holder.querySelector('.cv-custom');
    let cur = getBg();

    function show() {
      let matched = false;
      holder.querySelectorAll('button.cv-bg').forEach(b => {
        const on = b.dataset.bg === cur;
        matched = matched || on;
        b.classList.toggle('active', on);
      });
      custom.classList.toggle('active', !matched);
      if (!matched) { picker.value = cur; custom.querySelector('i').style.background = cur; }
      applyBg(targets(), cur);
    }
    function set(v) { cur = v; setBg(v); show(); }

    holder.addEventListener('click', e => {
      const b = e.target.closest('button.cv-bg');
      if (b) set(b.dataset.bg);
    });
    picker.addEventListener('input', () => set(picker.value));
    show();
    return { refresh: show, get: () => cur };
  }

  /**
   * viewport：外框（overflow hidden），stage：被缩放的内容，bar：放按钮的容器
   * pixelW()：内容对应的真实图片宽度（像素），用来显示「实际像素」比例和 1:1
   * canPan(e)：单指 / 左键按下时是否拖动画面（否则交给内容自己处理，比如裁剪框）
   * onChange(z)：缩放改变后回调
   */
  function zoomable({ viewport, stage, bar, pixelW, canPan = () => true, onChange }) {
    viewport.classList.add('cv-viewport');
    stage.classList.add('cv-stage');
    if (bar) {
      bar.classList.add('cv-zoombar');
      bar.innerHTML = `
        <button type="button" class="crop-btn" data-z="out" title="缩小">−</button>
        <span class="cv-zoom-val" title="相对图片实际像素的显示比例">100%</span>
        <button type="button" class="crop-btn" data-z="in" title="放大">＋</button>
        <button type="button" class="crop-btn" data-z="fit" title="整张显示">适应</button>
        <button type="button" class="crop-btn" data-z="1" title="按图片实际像素显示（1 个图片像素 = 1 个屏幕像素）">1:1</button>`;
    }
    const valEl = bar && bar.querySelector('.cv-zoom-val');
    let z = 1, tx = 0, ty = 0;
    let space = false;

    // 不缩放时（z = 1）内容在屏幕上的宽度
    function fitWidth() {
      const t = stage.style.transform;
      stage.style.transform = '';
      const w = stage.getBoundingClientRect().width;
      stage.style.transform = t;
      return w;
    }
    function maxZ() {
      const fw = fitWidth(), pw = pixelW ? pixelW() : 0;
      if (!fw || !pw) return 32;
      return Math.max(4, MAX_PIXEL_SCALE * pw / fw);
    }

    function apply() {
      // 平移限制：图片至少留 60px 在可视区内
      const vr = viewport.getBoundingClientRect();
      stage.style.transform = '';
      const base = stage.getBoundingClientRect();
      const w = base.width * z, h = base.height * z;
      const m = Math.min(60, w / 2, h / 2);
      if (z === 1) { tx = 0; ty = 0; } else {
        tx = Math.min(vr.right - base.left - m, Math.max(vr.left - base.left - w + m, tx));
        ty = Math.min(vr.bottom - base.top - m, Math.max(vr.top - base.top - h + m, ty));
      }
      stage.style.transform = z === 1 ? '' : `translate(${tx}px, ${ty}px) scale(${z})`;
      stage.style.setProperty('--z', z);
      const pw = pixelW ? pixelW() : 0;
      const ps = pw && base.width ? base.width * z / pw : z; // 1 个图片像素占几个屏幕像素
      if (valEl) valEl.textContent = (ps >= 10 ? Math.round(ps * 100) : +(ps * 100).toFixed(ps < 0.1 ? 1 : 0)) + '%';
      viewport.classList.toggle('cv-zoomed', z > 1);
      viewport.classList.toggle('cv-pixelated', ps >= 2);
      if (onChange) onChange(z);
    }

    // 以屏幕上某一点为中心缩放（该点下的图片内容保持不动）
    function zoomAt(nz, cx, cy) {
      nz = Math.min(maxZ(), Math.max(1, nz));
      if (Math.abs(nz - z) < 1e-6) return;
      const r = stage.getBoundingClientRect();
      tx += (cx - r.left) * (1 - nz / z);
      ty += (cy - r.top) * (1 - nz / z);
      z = nz;
      apply();
    }
    function center() {
      const vr = viewport.getBoundingClientRect();
      return [vr.left + vr.width / 2, vr.top + vr.height / 2];
    }
    function reset() { z = 1; tx = 0; ty = 0; apply(); }

    if (bar) bar.addEventListener('click', e => {
      const b = e.target.closest('[data-z]');
      if (!b) return;
      const k = b.dataset.z;
      if (k === 'fit') return reset();
      if (k === '1') {
        const fw = fitWidth(), pw = pixelW ? pixelW() : 0;
        if (!fw || !pw) return;
        return zoomAt(pw / fw, ...center());
      }
      zoomAt(z * (k === 'in' ? 1.5 : 1 / 1.5), ...center());
    });

    viewport.addEventListener('wheel', e => {
      e.preventDefault();
      zoomAt(z * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), e.clientX, e.clientY);
    }, { passive: false });
    viewport.addEventListener('dblclick', e => {
      if (z > 1) reset(); else zoomAt(3, e.clientX, e.clientY);
    });

    // 平移（鼠标中键 / 按住空格 / canPan 允许的地方）+ 双指捏合缩放
    const pointers = new Map();
    let pinch = null, pan = null;
    viewport.addEventListener('pointerdown', e => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z };
        pan = null;
        e.stopPropagation(); // 第二根手指不交给裁剪框
        return;
      }
      if (pointers.size !== 1) return;
      const want = e.button === 1 || (e.button === 0 && (space || canPan(e)));
      if (!want) return;
      e.preventDefault();
      e.stopPropagation(); // 这次按下只用来拖动画面
      pan = { x: e.clientX, y: e.clientY, tx, ty };
      viewport.setPointerCapture(e.pointerId);
      viewport.classList.add('cv-panning');
    }, true); // 捕获阶段：按住空格 / 中键时抢在裁剪框之前
    viewport.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        zoomAt(pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d, (a.x + b.x) / 2, (a.y + b.y) / 2);
      } else if (pan) {
        tx = pan.tx + e.clientX - pan.x;
        ty = pan.ty + e.clientY - pan.y;
        apply();
      }
    });
    const end = e => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (pointers.size === 0 && pan) { pan = null; viewport.classList.remove('cv-panning'); }
    };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => viewport.addEventListener(ev, end));
    viewport.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
    viewport.addEventListener('mousedown', e => e.preventDefault()); // 拖动时不选中页面文字；中键不触发自动滚动

    // 按住空格 = 临时拖动画面
    const isTyping = () => /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
    function onKey(e) {
      if (!viewport.isConnected) {
        document.removeEventListener('keydown', onKey); document.removeEventListener('keyup', onKey);
        window.removeEventListener('resize', onResize);
        return;
      }
      if (e.code !== 'Space' || isTyping()) return;
      const down = e.type === 'keydown';
      if (down && !viewport.matches(':hover')) return;
      if (!down && !space) return;
      e.preventDefault(); // 不让空格滚动页面或按下当前聚焦的按钮
      space = down;
      viewport.classList.toggle('cv-space', down);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onKey);
    function onResize() { if (viewport.isConnected && z > 1) apply(); }
    window.addEventListener('resize', onResize);

    return {
      reset, apply,
      get zoom() { return z; },
      isPinching: () => !!pinch,
      isPanning: () => !!pan || space
    };
  }

  window.CropView = { zoomable, bgPicker, applyBg, getBg };
})();
