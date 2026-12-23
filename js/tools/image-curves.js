/**
 * 图片处理 → 曲线调整
 * 像修图软件里的「曲线」：RGB 总曲线 + 红/绿/蓝单通道曲线，拖动控制点调整明暗和色彩。
 * 纯浏览器端处理，图片不会上传。预览用缩小图实时计算，下载时按原图尺寸重新计算。
 */
(function () {
  const PREVIEW_SIDE = 1000;
  const THUMB_SIDE = 144;
  const MAX_SIDE = 8000;
  const MAX_POINTS = 16;
  const HIT = 10;              // 点中控制点的半径（屏幕像素）

  const CHANNELS = [
    { key: 'rgb', name: 'RGB', color: '#111827', hist: 'rgba(107,114,128,.35)' },
    { key: 'r', name: '红', color: '#dc2626', hist: 'rgba(220,38,38,.22)' },
    { key: 'g', name: '绿', color: '#16a34a', hist: 'rgba(22,163,74,.22)' },
    { key: 'b', name: '蓝', color: '#2563eb', hist: 'rgba(37,99,235,.22)' }
  ];
  const LINEAR = () => [[0, 0], [255, 255]];

  const PRESETS = [
    { name: '原图', c: {} },
    { name: '增强对比', c: { rgb: [[0, 0], [64, 46], [192, 210], [255, 255]] } },
    { name: '柔和', c: { rgb: [[0, 0], [64, 80], [192, 178], [255, 255]] } },
    { name: '提亮', c: { rgb: [[0, 0], [110, 150], [255, 255]] } },
    { name: '压暗', c: { rgb: [[0, 0], [140, 105], [255, 255]] } },
    { name: '褪色', c: { rgb: [[0, 42], [70, 78], [190, 196], [255, 238]] } },
    { name: '暖色', c: { r: [[0, 0], [128, 145], [255, 255]], b: [[0, 0], [128, 110], [255, 255]] } },
    { name: '冷色', c: { r: [[0, 0], [128, 112], [255, 255]], b: [[0, 0], [128, 148], [255, 255]] } },
    { name: '青橙', c: {
      rgb: [[0, 0], [64, 56], [192, 200], [255, 255]],
      r: [[0, 0], [70, 58], [190, 205], [255, 255]],
      b: [[0, 0], [70, 88], [190, 172], [255, 240]]
    } },
    { name: '交叉冲印', c: {
      r: [[0, 0], [64, 48], [192, 212], [255, 255]],
      g: [[0, 0], [64, 54], [192, 206], [255, 255]],
      b: [[0, 36], [255, 220]]
    } },
    { name: '反相', c: { rgb: [[0, 255], [255, 0]] } }
  ];

  const clone = pts => pts.map(p => [p[0], p[1]]);
  function curvesFrom(c) {
    const o = {};
    CHANNELS.forEach(ch => { o[ch.key] = clone(c[ch.key] || LINEAR()); });
    return o;
  }
  const isLinear = pts => pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 255 && pts[1][1] === 255;

  /** 单调三次插值（Fritsch–Carlson），不会出现过冲，返回 256 项查找表 */
  function curveLut(pts) {
    const lut = new Uint8ClampedArray(256);
    const n = pts.length;
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    if (n === 1) { lut.fill(ys[0]); return lut; }
    const d = [], m = new Array(n);
    for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    let k = 0;
    for (let x = 0; x < 256; x++) {
      let y;
      if (x <= xs[0]) y = ys[0];
      else if (x >= xs[n - 1]) y = ys[n - 1];
      else {
        while (x > xs[k + 1]) k++;
        const h = xs[k + 1] - xs[k], t = (x - xs[k]) / h, t2 = t * t, t3 = t2 * t;
        y = (2 * t3 - 3 * t2 + 1) * ys[k] + (t3 - 2 * t2 + t) * h * m[k] +
            (-2 * t3 + 3 * t2) * ys[k + 1] + (t3 - t2) * h * m[k + 1];
      }
      lut[x] = Math.round(y);
    }
    return lut;
  }

  /** 三个通道最终的查找表：先过单通道曲线，再过 RGB 总曲线 */
  function buildLuts(curves) {
    const m = curveLut(curves.rgb);
    return ['r', 'g', 'b'].map(k => {
      const c = curveLut(curves[k]), out = new Uint8ClampedArray(256);
      for (let i = 0; i < 256; i++) out[i] = m[c[i]];
      return out;
    });
  }

  function applyLuts(src, dst, luts) {
    const [lr, lg, lb] = luts;
    for (let i = 0; i < src.length; i += 4) {
      dst[i] = lr[src[i]]; dst[i + 1] = lg[src[i + 1]]; dst[i + 2] = lb[src[i + 2]]; dst[i + 3] = src[i + 3];
    }
  }

  function sourceAt(img, W, H, side) {
    const s = Math.min(1, side / Math.max(W, H));
    const w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    return { w, h, data: ctx.getImageData(0, 0, w, h) };
  }

  function histograms(d) {
    const h = { rgb: new Uint32Array(256), r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256) };
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      h.r[r]++; h.g[g]++; h.b[b]++;
      h.rgb[(r * 77 + g * 150 + b * 29) >> 8]++;
    }
    return h;
  }

  function render(container) {
    container.innerHTML = `
      <div class="crop-tool crv-tool">
        <label class="crop-drop" id="crvDrop">
          <input type="file" accept="image/*" id="crvFile" hidden>
          <div class="crop-drop-icon">📈</div>
          <div><strong>点击选择图片</strong>，或把图片拖到这里</div>
          <div class="crop-hint">也可以直接 Ctrl+V 粘贴截图 · 在你的浏览器里本地处理，图片不会上传</div>
        </label>

        <div class="crop-work" id="crvWork" hidden>
          <div class="crop-toolbar">
            <span class="crop-label">预设曲线</span>
            <button type="button" class="crop-btn crv-change" id="crvChange">换一张图片</button>
          </div>
          <div class="adj-presets" id="crvPresets">
            ${PRESETS.map((pr, i) => `
              <button type="button" data-i="${i}" class="${i === 0 ? 'active' : ''}">
                <canvas></canvas><span>${pr.name}</span>
              </button>`).join('')}
          </div>

          <div class="crv-main">
            <div class="crop-compare">
              <section class="crop-pane">
                <div class="crop-pane-head">
                  <strong>原图</strong>
                  <span class="crop-pane-meta" id="crvOrigInfo"></span>
                </div>
                <div class="crop-pane-body crop-checker">
                  <canvas id="crvOrig" title="点图片上的某处，曲线上会标出这个颜色的位置"></canvas>
                </div>
              </section>

              <section class="crop-pane">
                <div class="crop-pane-head">
                  <strong>调整后</strong>
                  <span class="crop-pane-meta" id="crvInfo"></span>
                </div>
                <div class="crop-pane-body crop-checker">
                  <canvas id="crvPreview"></canvas>
                </div>
                <div class="crop-actions">
                  <select id="crvFormat" aria-label="保存格式">
                    <option value="image/jpeg">JPG（体积小）</option>
                    <option value="image/png">PNG（无损，保留透明）</option>
                  </select>
                  <button type="button" class="crop-btn primary" id="crvDownload">下载结果</button>
                </div>
              </section>
            </div>

            <aside class="adj-panel crv-panel">
              <div class="adj-panel-head">
                <strong>曲线</strong>
                <span class="crv-head-btns">
                  <button type="button" class="crop-btn" id="crvAuto" title="按直方图自动设置黑场和白场">自动</button>
                  <button type="button" class="crop-btn" id="crvReset">全部重置</button>
                </span>
              </div>
              <div class="crv-tabs" id="crvTabs">
                ${CHANNELS.map((ch, i) => `
                  <button type="button" data-ch="${ch.key}" class="${i === 0 ? 'active' : ''}" style="--c:${ch.color}">
                    ${ch.name}<i></i>
                  </button>`).join('')}
              </div>
              <div class="crv-editor">
                <canvas id="crvGraph"></canvas>
                <div class="crv-bar" id="crvBar"></div>
              </div>
              <div class="crv-io">
                <label>输入 <input type="number" min="0" max="255" id="crvIn" disabled></label>
                <label>输出 <input type="number" min="0" max="255" id="crvOut" disabled></label>
                <button type="button" class="crop-btn" id="crvDel" disabled title="删除选中的点">删除点</button>
              </div>
              <div class="crv-row">
                <label class="crv-check"><input type="checkbox" id="crvOthers" checked> 显示其他通道曲线</label>
                <button type="button" class="crop-btn" id="crvChReset">重置此通道</button>
              </div>
              <div class="crop-hint">
                在曲线上点一下 = 加点，拖动 = 调整；双击点或把点拖出框外 = 删除。<br>
                曲线往上 = 变亮，往下 = 变暗；S 形 = 增强对比。<br>
                点左边原图上的某处，曲线上会标出那个颜色的位置。
              </div>
            </aside>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('crvDrop'), fileInput = $('crvFile'), work = $('crvWork');
    const origCanvas = $('crvOrig'), preview = $('crvPreview');
    const formatSel = $('crvFormat'), downloadBtn = $('crvDownload');
    const graph = $('crvGraph');
    const inInput = $('crvIn'), outInput = $('crvOut'), delBtn = $('crvDel');
    const presetBtns = [...container.querySelectorAll('#crvPresets button')];
    const tabBtns = [...container.querySelectorAll('#crvTabs button')];

    let img = null, W = 0, H = 0, fileName = 'image', objectUrl = null;
    let src = null, outData = null, hist = null;
    let curves = curvesFrom({});
    let ch = 'rgb';
    let sel = -1;              // 当前通道选中的点序号
    let probe = null;          // 在原图上点的颜色 [r,g,b]
    let pending = false;
    let hi = null;             // 放大查看时用的高清原图像素（用到时才生成）

    // ---------- 放大查看 / 预览底色 ----------
    const origBody = origCanvas.parentElement, outBody = preview.parentElement;
    const origView = CropView.pane({ body: origBody, content: origCanvas, pixelW: () => W, onTap: pickColor });
    const outView = CropView.pane({ body: outBody, content: preview, pixelW: () => W, onChange: () => sharp.request() });
    const sharp = CropView.sharp({
      view: outView,
      needed: () => src && CropView.hiSide(W, H) > PREVIEW_SIDE,
      render() {
        hi = hi || sourceAt(img, W, H, CropView.hiSide(W, H));
        const out = new ImageData(hi.w, hi.h);
        applyLuts(hi.data.data, out.data, buildLuts(curves));
        preview.width = hi.w; preview.height = hi.h;
        preview.getContext('2d').putImageData(out, 0, 0);
      }
    });
    CropView.link(origView, outView);
    CropView.bgBar(container.querySelector('.crv-main'), () => [origBody, outBody]);

    // ---------- 曲线编辑器 ----------
    let gSize = 256, dpr = 1;
    function sizeGraph() {
      const w = Math.round(graph.parentElement.clientWidth) || 256;
      dpr = window.devicePixelRatio || 1;
      gSize = w;
      graph.style.width = graph.style.height = w + 'px';
      graph.width = graph.height = Math.round(w * dpr);
    }
    const toPx = v => v / 255 * gSize;                    // 数值 → 画布坐标（x）
    const toPy = v => (1 - v / 255) * gSize;              // 数值 → 画布坐标（y）

    function drawGraph() {
      if (!gSize) return;
      const ctx = graph.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, gSize, gSize);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, gSize, gSize);

      // 直方图
      if (hist) {
        const hh = hist[ch];
        let max = 0;
        const sorted = [...hh].sort((a, b) => b - a);
        max = sorted[2] || sorted[0] || 1;       // 去掉极端尖峰，让整体形状看得清
        const info = CHANNELS.find(c => c.key === ch);
        ctx.fillStyle = info.hist;
        ctx.beginPath();
        ctx.moveTo(0, gSize);
        for (let i = 0; i < 256; i++) {
          const y = gSize - Math.min(1, hh[i] / max) * gSize * 0.92;
          ctx.lineTo(toPx(i), y); ctx.lineTo(toPx(i + 1), y);
        }
        ctx.lineTo(gSize, gSize);
        ctx.closePath();
        ctx.fill();
      }

      // 网格（四等分）+ 对角参考线
      ctx.strokeStyle = '#e5e7eb';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < 4; i++) {
        const p = Math.round(gSize * i / 4) + 0.5;
        ctx.moveTo(p, 0); ctx.lineTo(p, gSize);
        ctx.moveTo(0, p); ctx.lineTo(gSize, p);
      }
      ctx.stroke();
      ctx.strokeStyle = '#d1d5db';
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(0, gSize); ctx.lineTo(gSize, 0); ctx.stroke();
      ctx.setLineDash([]);

      const drawCurve = (key, width, alpha) => {
        const lut = curveLut(curves[key]);
        ctx.strokeStyle = CHANNELS.find(c => c.key === key).color;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = width;
        ctx.beginPath();
        for (let i = 0; i < 256; i++) {
          const x = toPx(i), y = toPy(lut[i]);
          i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
      };

      if ($('crvOthers').checked) {
        CHANNELS.forEach(c => { if (c.key !== ch && !isLinear(curves[c.key])) drawCurve(c.key, 1.2, 0.45); });
      }
      drawCurve(ch, 2, 1);

      // 原图上取的颜色在曲线上的位置
      if (probe) {
        const v = ch === 'rgb' ? (probe[0] * 77 + probe[1] * 150 + probe[2] * 29) >> 8 : probe['rgb'.indexOf(ch)];
        const lut = curveLut(curves[ch]);
        const x = toPx(v), y = toPy(lut[v]);
        ctx.strokeStyle = '#f59e0b';
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(x, gSize); ctx.lineTo(x, y); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
      }

      // 控制点
      const pts = curves[ch];
      pts.forEach((p, i) => {
        const x = toPx(p[0]), y = toPy(p[1]);
        ctx.beginPath();
        ctx.rect(x - 4.5, y - 4.5, 9, 9);
        ctx.fillStyle = i === sel ? CHANNELS.find(c => c.key === ch).color : '#fff';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = CHANNELS.find(c => c.key === ch).color;
        ctx.stroke();
      });
    }

    function syncIO() {
      const p = curves[ch][sel];
      inInput.disabled = outInput.disabled = !p;
      delBtn.disabled = !p || curves[ch].length <= 2;
      inInput.value = p ? p[0] : '';
      outInput.value = p ? p[1] : '';
    }

    function syncTabs() {
      $('crvBar').style.setProperty('--c', ch === 'rgb' ? '#fff' : { r: '#f00', g: '#0f0', b: '#00f' }[ch]);
      tabBtns.forEach(b => {
        b.classList.toggle('active', b.dataset.ch === ch);
        b.classList.toggle('changed', !isLinear(curves[b.dataset.ch]));
      });
    }

    function changed(fromPreset) {
      if (!fromPreset) markPreset(CHANNELS.every(c => isLinear(curves[c.key])) ? 0 : -1);
      syncTabs();
      syncIO();
      drawGraph();
      update();
    }

    function eventVal(e) {
      const r = graph.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      return { px, py, x: px / r.width * 255, y: (1 - py / r.height) * 255, out: px < -20 || px > r.width + 20 || py < -20 || py > r.height + 20 };
    }

    function hitPoint(px, py) {
      const r = graph.getBoundingClientRect();
      let best = -1, bd = HIT * HIT;
      curves[ch].forEach((p, i) => {
        const dx = p[0] / 255 * r.width - px, dy = (1 - p[1] / 255) * r.height - py;
        const d = dx * dx + dy * dy;
        if (d <= bd) { bd = d; best = i; }
      });
      return best;
    }

    // 把选中点的 x 限制在左右邻点之间
    function placePoint(i, x, y) {
      const pts = curves[ch];
      const lo = i > 0 ? pts[i - 1][0] + 1 : 0;
      const hi = i < pts.length - 1 ? pts[i + 1][0] - 1 : 255;
      pts[i][0] = Math.max(lo, Math.min(hi, Math.round(x)));
      pts[i][1] = Math.max(0, Math.min(255, Math.round(y)));
    }

    let drag = null;
    graph.addEventListener('pointerdown', e => {
      if (!img) return;
      e.preventDefault();
      const v = eventVal(e);
      let i = hitPoint(v.px, v.py);
      if (i < 0) {
        const pts = curves[ch];
        if (pts.length >= MAX_POINTS) { alert(`每条曲线最多 ${MAX_POINTS} 个点`); return; }
        const x = Math.max(0, Math.min(255, Math.round(v.x)));
        if (pts.some(p => p[0] === x)) return;
        // 点在曲线附近就加在曲线上（不让画面突然跳），离得远就加在点击处
        const cy = curveLut(pts)[x];
        const r = graph.getBoundingClientRect();
        const y = Math.abs((cy - v.y) / 255 * r.height) < 12 ? cy : Math.max(0, Math.min(255, Math.round(v.y)));
        i = pts.findIndex(p => p[0] > x);
        if (i < 0) i = pts.length;
        pts.splice(i, 0, [x, y]);
      }
      sel = i;
      drag = { id: e.pointerId, removed: false, start: curves[ch][i].slice() };
      graph.setPointerCapture(e.pointerId);
      changed();
    });
    graph.addEventListener('pointermove', e => {
      if (!drag) {
        if (img) { const v = eventVal(e); graph.style.cursor = hitPoint(v.px, v.py) >= 0 ? 'move' : 'crosshair'; }
        return;
      }
      if (drag.id !== e.pointerId) return;
      const v = eventVal(e);
      const pts = curves[ch];
      if (drag.removed) {
        // 拖回框内：把点放回去
        if (!v.out) { pts.splice(drag.idx, 0, [0, 0]); sel = drag.idx; drag.removed = false; placePoint(sel, v.x, v.y); }
      } else if (v.out && sel > 0 && sel < pts.length - 1) {
        // 中间的点拖出框外 = 删除（松手前拖回来还能恢复）
        drag.removed = true; drag.idx = sel; pts.splice(sel, 1); sel = -1;
      } else {
        placePoint(sel, v.x, v.y);
      }
      changed();
    });
    const endDrag = e => {
      if (!drag || drag.id !== e.pointerId) return;
      drag = null;
      changed();
    };
    graph.addEventListener('pointerup', endDrag);
    graph.addEventListener('pointercancel', endDrag);
    graph.addEventListener('dblclick', e => {
      const v = eventVal(e);
      const i = hitPoint(v.px, v.py);
      const pts = curves[ch];
      if (i > 0 && i < pts.length - 1) { pts.splice(i, 1); sel = -1; changed(); }
    });

    function setFromInputs() {
      if (sel < 0) return;
      const x = Math.max(0, Math.min(255, +inInput.value || 0));
      const y = Math.max(0, Math.min(255, +outInput.value || 0));
      placePoint(sel, x, y);
      changed();
    }
    inInput.addEventListener('change', setFromInputs);
    outInput.addEventListener('change', setFromInputs);
    delBtn.addEventListener('click', () => {
      const pts = curves[ch];
      if (sel < 0 || pts.length <= 2) return;
      pts.splice(sel, 1);
      sel = Math.min(sel, pts.length - 1);
      changed();
    });

    // 键盘：方向键微调选中的点，Delete 删除
    graph.tabIndex = 0;
    graph.addEventListener('keydown', e => {
      if (sel < 0) return;
      const p = curves[ch][sel], step = e.shiftKey ? 10 : 1;
      const k = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
      if (k) { e.preventDefault(); placePoint(sel, p[0] + k[0], p[1] + k[1]); changed(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && curves[ch].length > 2) { e.preventDefault(); delBtn.click(); }
    });

    $('crvTabs').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      ch = b.dataset.ch; sel = -1;
      changed(true);
    });
    $('crvOthers').addEventListener('change', drawGraph);
    $('crvChReset').addEventListener('click', () => { curves[ch] = LINEAR(); sel = -1; changed(); });
    $('crvReset').addEventListener('click', () => { curves = curvesFrom({}); sel = -1; markPreset(0); changed(true); });

    // 自动：红绿蓝各自把最暗 / 最亮的 0.1% 像素拉到纯黑 / 纯白
    $('crvAuto').addEventListener('click', () => {
      if (!hist) return;
      const total = hist.rgb.reduce((a, b) => a + b, 0) || 1;
      const cut = total * 0.001;
      ['r', 'g', 'b'].forEach(k => {
        const hh = hist[k];
        let lo = 0, hi = 255, s = 0;
        for (; lo < 255; lo++) { s += hh[lo]; if (s > cut) break; }
        s = 0;
        for (; hi > 0; hi--) { s += hh[hi]; if (s > cut) break; }
        curves[k] = hi - lo < 10 ? LINEAR() : [[lo, 0], [hi, 255]];
      });
      sel = -1;
      changed();
    });

    function markPreset(idx) { presetBtns.forEach((b, i) => b.classList.toggle('active', i === idx)); }
    $('crvPresets').addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const i = +btn.dataset.i;
      curves = curvesFrom(PRESETS[i].c);
      sel = -1;
      markPreset(i);
      changed(true);
    });

    // 在原图上点（没有拖动）→ 曲线上标出这个颜色
    function pickColor(e) {
      if (!src) return;
      const r = origCanvas.getBoundingClientRect();
      const x = Math.floor((e.clientX - r.left) / r.width * src.w), y = Math.floor((e.clientY - r.top) / r.height * src.h);
      if (x < 0 || y < 0 || x >= src.w || y >= src.h) return;
      const i = (y * src.w + x) * 4, d = src.data.data;
      probe = [d[i], d[i + 1], d[i + 2]];
      drawGraph();
    }

    // ---------- 载入图片 ----------
    function loadFile(file) {
      if (!file || !file.type.startsWith('image/')) { alert('请选择图片文件'); return; }
      fileName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
      const isPng = /png|webp|gif/.test(file.type);
      const el = new Image();
      el.onload = () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = el.src;
        img = el;
        W = el.naturalWidth; H = el.naturalHeight;
        formatSel.value = isPng ? 'image/png' : 'image/jpeg';
        drop.hidden = true; work.hidden = false;
        $('crvOrigInfo').textContent = `${W} × ${H} px`;
        $('crvInfo').textContent = `${W} × ${H} px`;

        src = sourceAt(img, W, H, PREVIEW_SIDE);
        hi = null;
        CropView.drawOriginal(origCanvas, img, W, H);
        origView.fit(W, H); outView.fit(W, H);
        outData = new ImageData(src.w, src.h);
        hist = histograms(src.data.data);
        probe = null;

        sizeGraph();
        drawThumbs();
        changed(true);
      };
      el.onerror = () => { URL.revokeObjectURL(el.src); alert('图片无法读取，请换一张试试'); };
      el.src = URL.createObjectURL(file);
    }

    function drawThumbs() {
      const t = sourceAt(img, W, H, THUMB_SIDE);
      const out = new ImageData(t.w, t.h);
      presetBtns.forEach((btn, i) => {
        const c = btn.querySelector('canvas');
        c.width = t.w; c.height = t.h;
        applyLuts(t.data.data, out.data, buildLuts(curvesFrom(PRESETS[i].c)));
        c.getContext('2d').putImageData(out, 0, 0);
      });
    }

    function update() {
      if (pending || !src) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        applyLuts(src.data.data, outData.data, buildLuts(curves));
        preview.width = src.w; preview.height = src.h;
        preview.getContext('2d').putImageData(outData, 0, 0);
        sharp.invalidate();
      });
    }

    const ro = new ResizeObserver(() => {
      if (!container.isConnected) { ro.disconnect(); return; }
      if (img && Math.round(graph.parentElement.clientWidth) !== gSize) { sizeGraph(); drawGraph(); }
    });
    ro.observe(graph.parentElement);

    // ---------- 选择 / 拖入 / 粘贴 ----------
    fileInput.addEventListener('change', () => loadFile(fileInput.files[0]));
    ['dragenter', 'dragover'].forEach(ev => container.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => container.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
    container.addEventListener('drop', e => loadFile(e.dataTransfer.files[0]));
    function onPaste(e) {
      if (!container.isConnected) { document.removeEventListener('paste', onPaste); return; }
      const item = [...(e.clipboardData || {}).items || []].find(i => i.type.startsWith('image/'));
      if (item) loadFile(item.getAsFile());
    }
    document.addEventListener('paste', onPaste);
    $('crvChange').addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });

    // ---------- 下载（按原图尺寸重新计算） ----------
    downloadBtn.addEventListener('click', () => {
      if (!img) return;
      const type = formatSel.value;
      downloadBtn.disabled = true;
      downloadBtn.textContent = '处理中…';
      setTimeout(() => {
        const done = () => { downloadBtn.disabled = false; downloadBtn.textContent = '下载结果'; };
        try {
          const full = sourceAt(img, W, H, MAX_SIDE);
          const out = new ImageData(full.w, full.h);
          applyLuts(full.data.data, out.data, buildLuts(curves));
          const canvas = document.createElement('canvas');
          canvas.width = full.w; canvas.height = full.h;
          const ctx = canvas.getContext('2d');
          if (type === 'image/jpeg') {
            const tmp = document.createElement('canvas');
            tmp.width = full.w; tmp.height = full.h;
            tmp.getContext('2d').putImageData(out, 0, 0);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, full.w, full.h);
            ctx.drawImage(tmp, 0, 0);
          } else {
            ctx.putImageData(out, 0, 0);
          }
          canvas.toBlob(blob => {
            done();
            if (!blob) { alert('导出失败，请换一种格式试试'); return; }
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${fileName}_curves.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          }, type, 0.92);
        } catch (err) {
          console.error(err);
          done();
          alert('图片太大，处理失败，请换一张小一点的图片试试');
        }
      }, 30);
    });
  }

  MODULES.find(m => m.id === 'image').tools.push({
    id: 'curves',
    name: '曲线调整',
    desc: '像修图软件一样拖动曲线调明暗和色彩，RGB 总曲线 + 红绿蓝单通道，带直方图和预设',
    render
  });
})();
