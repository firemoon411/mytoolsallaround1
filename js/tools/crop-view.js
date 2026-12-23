/**
 * 所有图片功能共用的「放大查看」和「预览底色」：
 *  - CropView.zoomable：图片区域放大缩小、拖动查看（滚轮 / 双指捏合 / 按钮 / 双击）
 *  - CropView.pane：给普通的预览框一次性加上缩放按钮和放大功能（内部用 zoomable）
 *  - CropView.link：左右两个预览框同步放大、移动，方便对比同一位置
 *  - CropView.sharp：放大后把缩小的预览换成原图清晰度
 *  - CropView.bgPicker / bgBar：切换预览背景颜色，方便看清边缘（选择会记住，不影响下载）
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
   * canWheel(e) / canDbl(e)：滚轮 / 双击是否用来缩放画面
   * onChange(z)：缩放改变后回调；onTap(e)：按下没有拖动就松开；onPinch()：第二根手指放下
   */
  function zoomable({ viewport, stage, bar, pixelW, canPan = () => true, canWheel = () => true, canDbl = () => true, onChange, onTap, onPinch }) {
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
    const peers = []; // 同步缩放的其他预览框：{ view, when }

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

    function apply(fromPeer) {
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
      if (fromPeer !== true) peers.forEach(p => { if (p.when()) p.view.follow(z, tx, ty); });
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
      if (!canWheel(e)) return;
      e.preventDefault();
      zoomAt(z * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), e.clientX, e.clientY);
    }, { passive: false });
    viewport.addEventListener('dblclick', e => {
      if (!canDbl(e)) return;
      if (z > 1) reset(); else zoomAt(3, e.clientX, e.clientY);
    });

    // 平移（鼠标中键 / 按住空格 / canPan 允许的地方）+ 双指捏合缩放
    const pointers = new Map();
    let pinch = null, pan = null;
    viewport.addEventListener('pointerdown', e => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        pan = null;
        if (onPinch) onPinch();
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
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        // 两指一起移动 = 平移
        tx += mx - pinch.x; ty += my - pinch.y;
        pinch.x = mx; pinch.y = my;
        apply();
        zoomAt(pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d, mx, my);
      } else if (pan) {
        tx = pan.tx + e.clientX - pan.x;
        ty = pan.ty + e.clientY - pan.y;
        apply();
      }
    });
    const end = e => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (pointers.size === 0 && pan) {
        const moved = Math.hypot(e.clientX - pan.x, e.clientY - pan.y) > 4;
        if (onTap && e.type === 'pointerup' && e.button === 0 && !space && !moved) onTap(e);
        pan = null;
        viewport.classList.remove('cv-panning');
      }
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
      reset, apply, peers,
      follow(nz, x, y) { z = nz; tx = x; ty = y; apply(true); },
      get zoom() { return z; },
      isPinching: () => !!pinch,
      isPanning: () => !!pan || space
    };
  }

  // 两个预览框同步缩放和移动；when() 返回 false 时各看各的
  function link(a, b, when = () => true) {
    a.peers.push({ view: b, when });
    b.peers.push({ view: a, when });
  }

  /**
   * 给一个预览框（crop-pane-body）加上放大功能。
   * content：要放大的元素（canvas / img，会包进一层），或传 stage 使用现成的容器。
   * 其余参数同 zoomable。返回值多一个 fit(w, h, keep)：按图片宽高设定显示大小，
   * 之后画布换成高清 / 低清都不会跳动；keep = true 时保留当前的放大状态。
   */
  function pane({ body, content, stage, ...opts }) {
    if (!stage) {
      stage = document.createElement('div');
      content.before(stage);
      stage.append(content);
    }
    stage.classList.add('cv-fit');
    const bar = document.createElement('div');
    body.before(bar);
    body.classList.add('cv-page');
    const view = zoomable({ viewport: body, stage, bar, ...opts });
    view.stage = stage;
    view.fit = (w, h, keep) => {
      stage.style.width = `min(100%, ${w}px, calc(var(--cv-maxh, 65vh) * ${w / h}))`;
      stage.style.aspectRatio = `${w} / ${h}`;
      if (keep) view.apply(); else view.reset();
    };
    return view;
  }

  /**
   * 平时用缩小的预览图（计算快），放大后停顿片刻再换成高清的。
   * needed()：高清图是否比当前预览更清晰；render()：把高清结果画到预览画布上。
   * 用法：每次画完低清预览调用 invalidate()，缩放改变时调用 request()。
   */
  function sharp({ view, needed, render, delay = 300 }) {
    let timer = 0, fresh = false;
    const body = view.stage.parentElement;
    function cancel() { clearTimeout(timer); timer = 0; body.classList.remove('cv-busy'); }
    function request() {
      if (fresh || timer || view.zoom <= 1 || !needed()) return;
      timer = setTimeout(() => {
        body.classList.add('cv-busy');
        timer = setTimeout(() => { // 先让「正在加载」显示出来
          if (body.isConnected && view.zoom > 1) {
            try { render(); fresh = true; } catch (e) { console.error(e); }
          }
          cancel();
        }, 40);
      }, delay);
    }
    return { request, invalidate() { fresh = false; cancel(); request(); } };
  }

  // 高清预览的尺寸：最多 maxPixels 像素，避免太慢或内存不够。返回最长边
  function hiSide(W, H, maxPixels = 16e6) {
    return Math.floor(Math.max(W, H) * Math.min(1, Math.sqrt(maxPixels / (W * H))));
  }

  // 把原图按最清晰的尺寸画到画布上
  function drawOriginal(canvas, img, W, H) {
    const s = hiSide(W, H) / Math.max(W, H);
    canvas.width = Math.max(1, Math.round(W * s));
    canvas.height = Math.max(1, Math.round(H * s));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  }

  // 在 before 前面插入一行「预览底色」，targets() 返回要换底色的元素
  function bgBar(before, targets, tip = '图片可以用滚轮或双指放大，按住拖动查看。') {
    const row = document.createElement('div');
    row.className = 'crop-toolbar cv-bgbar';
    row.innerHTML = `<span class="crop-label">预览底色</span><div></div>
      <span class="crop-hint">只是方便看清边缘和透明部分，不影响下载的图片。${tip}</span>`;
    before.before(row);
    return bgPicker(row.querySelector('div'), targets);
  }

  window.CropView = { zoomable, bgPicker, applyBg, getBg, pane, link, sharp, hiSide, drawOriginal, bgBar };
})();
