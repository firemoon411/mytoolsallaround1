/**
 * 图片处理 → 图片切割
 * 按「行 × 列」把图片切成若干小图（例如 2×3、1×20）：均匀切割，或「自由切割」拖动每条切割线。
 * 点击任一块可放大预览，可单张下载或打包 ZIP 下载。
 * 纯浏览器端处理，图片不会上传到任何服务器。ZIP 用本站 vendor/jszip/jszip.min.js。
 */
(function () {
  const FORMATS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  const PRESETS = [[1, 2], [2, 1], [2, 2], [2, 3], [3, 3], [1, 3], [3, 1], [4, 4], [1, 9]];
  const MAX_N = 100;          // 每个方向最多切多少份
  const PREVIEW_SIDE = 1000;  // 预览用缩小图最长边
  const ZIP_SRC = 'vendor/jszip/jszip.min.js';

  let zipPromise = null;
  function loadZip() {
    if (window.JSZip) return Promise.resolve();
    if (!zipPromise) {
      zipPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = ZIP_SRC;
        s.onload = resolve;
        s.onerror = () => { zipPromise = null; reject(new Error('打包组件加载失败，请检查网络后重试')); };
        document.head.appendChild(s);
      });
    }
    return zipPromise;
  }

  // 均分边界：第 i 条线的位置 = round(i × 总长 / 份数)，各块大小最多相差 1 像素
  const cuts = (len, n) => Array.from({ length: n + 1 }, (_, i) => Math.round(i * len / n));

  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function render(container) {
    container.innerHTML = `
      <div class="crop-tool split-tool">
        <label class="crop-drop" id="splitDrop">
          <input type="file" accept="image/*" id="splitFile" hidden>
          <div class="crop-drop-icon">🖼️</div>
          <div><strong>点击选择图片</strong>，或把图片拖到这里</div>
          <div class="crop-hint">也可以直接 Ctrl+V 粘贴截图 · 图片只在你的浏览器里处理，不会上传</div>
        </label>

        <div class="crop-work" id="splitWork" hidden>
          <div class="crop-toolbar">
            <span class="crop-label">切成</span>
            <div class="crop-fields split-fields">
              <label><input type="number" min="1" max="${MAX_N}" value="2" id="splitRows"> 行</label>
              <span class="split-x">×</span>
              <label><input type="number" min="1" max="${MAX_N}" value="2" id="splitCols"> 列</label>
            </div>
            <button type="button" class="crop-btn" id="splitSwap" title="行数和列数互换">⇄ 互换</button>
            <div class="split-mode" id="splitMode" role="group" aria-label="切割方式">
              <button type="button" data-mode="even" class="active">均匀切割</button>
              <button type="button" data-mode="free">自由切割</button>
            </div>
            <button type="button" class="crop-btn" id="splitChange">换一张图片</button>
          </div>

          <div class="crop-toolbar">
            <span class="crop-label">常用</span>
            <div class="crop-ratios" id="splitPresets">
              ${PRESETS.map(([r, c]) => `<button type="button" data-r="${r}" data-c="${c}">${r}×${c}</button>`).join('')}
            </div>
          </div>
          <div class="crop-hint split-tip">「行」是上下分几份（横着切几刀 + 1），「列」是左右分几份（竖着切几刀 + 1）。例如 2×3 = 上下 2 份、左右 3 份，共 6 张；1×20 = 竖着切成 20 条。</div>

          <div class="crop-compare">
            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>原图</strong>
                <span class="crop-pane-meta" id="splitOrigInfo"></span>
              </div>
              <div class="split-zoombar">
                <button type="button" class="crop-btn" id="splitZoomOut" title="缩小">−</button>
                <span class="split-zoom-val" id="splitZoomVal">100%</span>
                <button type="button" class="crop-btn" id="splitZoomIn" title="放大">＋</button>
                <button type="button" class="crop-btn" id="splitZoomFit" title="恢复整张显示">适应窗口</button>
                <span class="split-pos" id="splitPos"></span>
              </div>
              <div class="crop-pane-body crop-checker split-viewport" id="splitViewport">
                <div class="split-stage" id="splitStage">
                  <img id="splitImg" alt="待切割图片" draggable="false">
                  <svg class="split-lines" id="splitLines" preserveAspectRatio="none"></svg>
                </div>
              </div>
              <div class="crop-hint">滚轮（或双指捏合）缩放原图，按住图片空白处拖动可以移动查看。</div>
              <div class="crop-hint" id="splitLineTip">红色虚线就是切割位置。想自己决定位置，请选上面的「自由切割」。</div>
              <div class="crop-actions split-free-actions" id="splitFreeActions" hidden>
                <button type="button" class="crop-btn" id="splitReset">恢复均匀分布</button>
              </div>
            </section>

            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>切割结果</strong>
                <span class="crop-pane-meta" id="splitInfo"></span>
              </div>
              <div class="crop-pane-body split-result-body">
                <div class="split-grid" id="splitGrid"></div>
              </div>
              <div class="crop-hint">点击任意一小块可以放大单独预览，并单独下载它。编号按从左到右、从上到下的顺序。</div>
              <div class="crop-actions">
                <select id="splitFormat" aria-label="保存格式">
                  <option value="image/png">PNG（无损）</option>
                  <option value="image/jpeg">JPG（体积小）</option>
                  <option value="image/webp">WebP</option>
                </select>
                <button type="button" class="crop-btn primary" id="splitZip">打包下载全部（ZIP）</button>
              </div>
              <div class="crop-hint split-status" id="splitStatus"></div>
            </section>
          </div>
        </div>

        <div class="split-viewer" id="splitViewer" hidden>
          <div class="split-viewer-box" role="dialog" aria-modal="true" aria-label="单块预览">
            <div class="split-viewer-head">
              <strong id="splitViewTitle"></strong>
              <span class="crop-pane-meta" id="splitViewMeta"></span>
              <button type="button" class="split-viewer-close" id="splitViewClose" title="关闭（Esc）">✕</button>
            </div>
            <div class="split-viewer-body crop-checker">
              <button type="button" class="split-nav prev" id="splitPrev" title="上一张（←）">‹</button>
              <canvas id="splitViewCanvas"></canvas>
              <button type="button" class="split-nav next" id="splitNext" title="下一张（→）">›</button>
            </div>
            <div class="split-viewer-foot">
              <span class="crop-hint">键盘 ← → 切换，Esc 关闭</span>
              <button type="button" class="crop-btn primary" id="splitViewDl">下载这一张</button>
            </div>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('splitDrop'), fileInput = $('splitFile'), work = $('splitWork');
    const img = $('splitImg'), lines = $('splitLines'), grid = $('splitGrid');
    const rowsIn = $('splitRows'), colsIn = $('splitCols'), formatSel = $('splitFormat');
    const statusEl = $('splitStatus'), zipBtn = $('splitZip');

    let W = 0, H = 0, rows = 2, cols = 2;
    let fileName = 'image', objectUrl = null;
    let small = null; // 缩小后的预览图（canvas）
    let shown = '';   // 当前已画好的「图片 + 行 + 列」，没变就不重画
    let xs = [], ys = []; // 当前切割线位置（原图像素，含两端 0 和 W/H）
    let lastKey = '';     // 上一次画的「图片|行|列」
    let mode = 'even';    // even = 均匀切割；free = 自由切割（可拖动切割线）

    // ---------- 载入图片 ----------
    function loadFile(file) {
      if (!file || !file.type.startsWith('image/')) { alert('请选择图片文件'); return; }
      fileName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(file);
      img.onload = () => {
        W = img.naturalWidth; H = img.naturalHeight;
        drop.hidden = true; work.hidden = false;
        formatSel.value = FORMATS[file.type] ? file.type : 'image/png';
        $('splitOrigInfo').textContent = `${W} × ${H} 像素`;
        resetView();
        const s = Math.min(1, PREVIEW_SIDE / Math.max(W, H));
        small = document.createElement('canvas');
        small.width = Math.max(1, Math.round(W * s));
        small.height = Math.max(1, Math.round(H * s));
        const ctx = small.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, small.width, small.height);
        update();
      };
      img.onerror = () => alert('图片无法读取，请换一张试试');
      img.src = objectUrl;
    }

    fileInput.addEventListener('change', () => loadFile(fileInput.files[0]));
    ['dragenter', 'dragover'].forEach(ev => container.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.add('over');
    }));
    ['dragleave', 'drop'].forEach(ev => container.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.remove('over');
    }));
    container.addEventListener('drop', e => loadFile(e.dataTransfer.files[0]));
    function onPaste(e) {
      if (!container.isConnected) { document.removeEventListener('paste', onPaste); return; }
      const item = [...(e.clipboardData || {}).items || []].find(i => i.type.startsWith('image/'));
      if (item) loadFile(item.getAsFile());
    }
    document.addEventListener('paste', onPaste);
    $('splitChange').addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });

    // ---------- 行列设置 ----------
    function readInputs() {
      const norm = (input, max) => {
        let v = Math.round(+input.value);
        if (!Number.isFinite(v) || v < 1) v = 1;
        if (v > MAX_N) v = MAX_N;
        if (max && v > max) v = max; // 每块至少 1 像素
        return v;
      };
      rows = norm(rowsIn, H); cols = norm(colsIn, W);
    }
    function setRC(r, c) {
      rowsIn.value = r; colsIn.value = c;
      update();
    }
    [rowsIn, colsIn].forEach(inp => {
      inp.addEventListener('input', () => { if (inp.value !== '') update(); });
      inp.addEventListener('change', () => { update(); rowsIn.value = rows; colsIn.value = cols; });
    });
    $('splitSwap').addEventListener('click', () => setRC(cols, rows));
    $('splitPresets').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) setRC(+b.dataset.r, +b.dataset.c);
    });

    // ---------- 预览 ----------
    function update() {
      if (!W) return;
      readInputs();
      const key = `${objectUrl}|${rows}|${cols}`;
      if (key === shown) return;
      shown = key;
      if (!viewer.hidden) closeViewer();
      container.querySelectorAll('#splitPresets button').forEach(b =>
        b.classList.toggle('active', +b.dataset.r === rows && +b.dataset.c === cols));

      // 自由模式下只重排数量变了的那个方向，另一个方向已拖好的位置保留
      const sameImg = shown.startsWith(objectUrl + '|') && lastKey.startsWith(objectUrl + '|');
      if (mode === 'even' || !sameImg || xs.length !== cols + 1) xs = cuts(W, cols);
      if (mode === 'even' || !sameImg || ys.length !== rows + 1) ys = cuts(H, rows);
      lastKey = key;
      redraw();
    }

    // 原图上的切割线（SVG 坐标 = 原图像素）。自由模式下每条线多一条透明粗线，方便拖动
    function drawLines() {
      lines.setAttribute('viewBox', `0 0 ${W} ${H}`);
      const free = mode === 'free';
      let svg = '';
      const add = (dir, i, x1, y1, x2, y2) => {
        svg += `<line class="${dragging && dragging.dir === dir && dragging.i === i ? 'drag' : ''}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
        if (free) svg += `<line class="split-hit ${dir}" data-dir="${dir}" data-i="${i}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
      };
      for (let i = 1; i < cols; i++) add('v', i, xs[i], 0, xs[i], H);
      for (let i = 1; i < rows; i++) add('h', i, 0, ys[i], W, ys[i]);
      lines.innerHTML = svg;
      lines.classList.toggle('free', free);
    }

    function redraw() {
      drawLines();
      drawGrid();
    }

    function drawGrid() {
      // 每块尺寸说明
      const pw = [...new Set(xs.slice(1).map((x, i) => x - xs[i]))];
      const ph = [...new Set(ys.slice(1).map((y, i) => y - ys[i]))];
      const sizeText = (a) => a.length === 1 ? a[0] : `${Math.min(...a)}~${Math.max(...a)}`;
      $('splitInfo').textContent = `共 ${rows * cols} 张 · 每张约 ${sizeText(pw)} × ${sizeText(ph)} 像素`;

      // 切割结果小图
      const sx = small.width / W, sy = small.height / H;
      grid.style.gridTemplateColumns = `repeat(${cols}, auto)`;
      grid.style.setProperty('--gap', (rows * cols > 60 ? 2 : 6) + 'px');
      grid.innerHTML = '';
      // 让整体结果大小与原图预览差不多
      const boxMax = 460;
      const k = Math.min(boxMax / small.width, boxMax / small.height, 1);
      const pad = rows * cols > 1;
      let idx = 0;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          idx++;
          const x0 = Math.round(xs[c] * sx), x1 = Math.round(xs[c + 1] * sx);
          const y0 = Math.round(ys[r] * sy), y1 = Math.round(ys[r + 1] * sy);
          const cw = Math.max(1, x1 - x0), ch = Math.max(1, y1 - y0);
          const cell = document.createElement('button');
          cell.type = 'button';
          cell.className = 'split-cell';
          cell.title = `第 ${idx} 张（第 ${r + 1} 行第 ${c + 1} 列）· ${xs[c + 1] - xs[c]} × ${ys[r + 1] - ys[r]} 像素 · 点击预览`;
          cell.dataset.r = r; cell.dataset.c = c;
          const cv = document.createElement('canvas');
          cv.width = cw; cv.height = ch;
          cv.style.width = Math.max(1, cw * k) + 'px';
          cv.style.height = Math.max(1, ch * k) + 'px';
          cv.getContext('2d').drawImage(small, x0, y0, cw, ch, 0, 0, cw, ch);
          cell.appendChild(cv);
          if (pad && rows * cols <= 100) {
            const n = document.createElement('span');
            n.className = 'split-num';
            n.textContent = idx;
            cell.appendChild(n);
          }
          grid.appendChild(cell);
        }
      }
      statusEl.textContent = '';
      if (!viewer.hidden && viewIdx >= 0) showPiece(viewIdx);
    }

    // ---------- 自由切割：拖动切割线 ----------
    let dragging = null; // {dir:'v'|'h', i}
    let rafId = 0;
    function setMode(m) {
      mode = m;
      container.querySelectorAll('#splitMode button').forEach(b => b.classList.toggle('active', b.dataset.mode === m));
      $('splitFreeActions').hidden = m !== 'free';
      $('splitLineTip').textContent = m === 'free'
        ? '用鼠标（或手指）按住红色虚线拖动，就能调整切割位置。行数、列数决定有几条线。'
        : '红色虚线就是切割位置。想自己决定位置，请选上面的「自由切割」。';
      if (m === 'even') { xs = cuts(W, cols); ys = cuts(H, rows); }
      if (W) redraw();
    }
    $('splitMode').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b && b.dataset.mode !== mode) setMode(b.dataset.mode);
    });
    $('splitReset').addEventListener('click', () => { xs = cuts(W, cols); ys = cuts(H, rows); redraw(); });

    function moveLine(e) {
      const rect = img.getBoundingClientRect();
      const { dir, i } = dragging;
      if (dir === 'v') {
        const v = Math.round((e.clientX - rect.left) / rect.width * W);
        xs[i] = Math.min(xs[i + 1] - 1, Math.max(xs[i - 1] + 1, v));
      } else {
        const v = Math.round((e.clientY - rect.top) / rect.height * H);
        ys[i] = Math.min(ys[i + 1] - 1, Math.max(ys[i - 1] + 1, v));
      }
      showPos();
      drawLines();
      if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; drawGrid(); });
    }
    lines.addEventListener('pointerdown', e => {
      const hit = e.target.closest('.split-hit');
      if (!hit || mode !== 'free' || pointers.size) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = { dir: hit.dataset.dir, i: +hit.dataset.i };
      lines.setPointerCapture(e.pointerId);
      moveLine(e);
    });
    lines.addEventListener('pointermove', e => { if (dragging) moveLine(e); });
    const endDrag = () => { if (dragging) { dragging = null; posEl.textContent = ''; drawLines(); drawGrid(); } };
    const posEl = $('splitPos');
    function showPos() {
      const { dir, i } = dragging;
      posEl.textContent = dir === 'v'
        ? `第 ${i} 条竖线：距左边 ${xs[i]} 像素`
        : `第 ${i} 条横线：距上边 ${ys[i]} 像素`;
    }

    // ---------- 原图缩放 / 平移 ----------
    const viewport = $('splitViewport'), stage = $('splitStage');
    const ZMIN = 1, ZMAX = 32;
    let zoom = 1, tx = 0, ty = 0;
    function applyView() {
      // 平移限制：图片至少留 60px 在可视区内
      const vr = viewport.getBoundingClientRect();
      stage.style.transform = '';
      const base = stage.getBoundingClientRect();
      const w = base.width * zoom, h = base.height * zoom;
      const m = 60;
      const minX = vr.left - base.left - w + m, maxX = vr.right - base.left - m;
      const minY = vr.top - base.top - h + m, maxY = vr.bottom - base.top - m;
      tx = Math.min(maxX, Math.max(minX, tx));
      ty = Math.min(maxY, Math.max(minY, ty));
      stage.style.transform = `translate(${tx}px, ${ty}px) scale(${zoom})`;
      stage.style.setProperty('--z', zoom); // 切割线粗细不随缩放变粗
      $('splitZoomVal').textContent = Math.round(zoom * 100) + '%';
      viewport.classList.toggle('zoomed', zoom >= 4);
    }
    function resetView() { zoom = 1; tx = 0; ty = 0; applyView(); }
    // 以屏幕上某一点为中心缩放（该点下的图片内容保持不动）
    function zoomAt(nz, cx, cy) {
      nz = Math.min(ZMAX, Math.max(ZMIN, nz));
      if (nz === zoom) return;
      const r = stage.getBoundingClientRect();
      tx += (cx - r.left) * (1 - nz / zoom);
      ty += (cy - r.top) * (1 - nz / zoom);
      zoom = nz;
      if (zoom === 1) { tx = 0; ty = 0; }
      applyView();
    }
    function zoomCenter(f) {
      const vr = viewport.getBoundingClientRect();
      zoomAt(zoom * f, vr.left + vr.width / 2, vr.top + vr.height / 2);
    }
    $('splitZoomIn').addEventListener('click', () => zoomCenter(1.5));
    $('splitZoomOut').addEventListener('click', () => zoomCenter(1 / 1.5));
    $('splitZoomFit').addEventListener('click', resetView);
    viewport.addEventListener('wheel', e => {
      e.preventDefault();
      zoomAt(zoom * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), e.clientX, e.clientY);
    }, { passive: false });
    viewport.addEventListener('dblclick', e => {
      if (e.target.closest('.split-hit')) return;
      if (zoom > 1) resetView(); else zoomAt(3, e.clientX, e.clientY);
    });

    // 平移（单指 / 鼠标）+ 双指捏合缩放
    const pointers = new Map();
    let pinch = null, panFrom = null;
    viewport.addEventListener('pointerdown', e => {
      if (dragging || e.button > 0) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      viewport.setPointerCapture(e.pointerId);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: zoom };
        panFrom = null;
      } else if (pointers.size === 1) {
        panFrom = { x: e.clientX, y: e.clientY, tx, ty };
        viewport.classList.add('panning');
      }
    });
    viewport.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        zoomAt(pinch.z * d / pinch.d, (a.x + b.x) / 2, (a.y + b.y) / 2);
      } else if (panFrom) {
        tx = panFrom.tx + e.clientX - panFrom.x;
        ty = panFrom.ty + e.clientY - panFrom.y;
        applyView();
      }
    });
    const endPointer = e => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (pointers.size === 0) { panFrom = null; viewport.classList.remove('panning'); }
    };
    viewport.addEventListener('pointerup', endPointer);
    viewport.addEventListener('pointercancel', endPointer);
    window.addEventListener('resize', function onResize() {
      if (!container.isConnected) { window.removeEventListener('resize', onResize); return; }
      if (W) applyView();
    });
    lines.addEventListener('pointerup', endDrag);
    lines.addEventListener('pointercancel', endDrag);

    // ---------- 导出 ----------
    const digits = () => String(rows * cols).length;
    const pieceName = (r, c, ext) => {
      const idx = String(r * cols + c + 1).padStart(Math.max(2, digits()), '0');
      return `${fileName}_${idx}.${ext}`;
    };

    function pieceBlob(r, c, type) {
      const w = xs[c + 1] - xs[c], h = ys[r + 1] - ys[r];
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (type === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
      ctx.drawImage(img, xs[c], ys[r], w, h, 0, 0, w, h);
      return new Promise((resolve, reject) => canvas.toBlob(
        b => b ? resolve(b) : reject(new Error('导出失败，请换一种格式试试')), type, 0.92));
    }

    // ---------- 单块预览 ----------
    const viewer = $('splitViewer'), viewCanvas = $('splitViewCanvas');
    const viewBody = viewCanvas.parentElement;
    const notNav = e => !e.target.closest('.split-nav');
    let pieceW = 0; // 当前这一块的宽度（原图像素）
    const pieceView = CropView.pane({ body: viewBody, content: viewCanvas, pixelW: () => pieceW, canPan: notNav, canDbl: notNav });
    CropView.bgBar(container.querySelector('.crop-compare'),
      () => [$('splitViewport'), grid.parentElement, viewBody], '点开任意一小块后，也可以用滚轮或双指放大检查边缘。');
    let viewIdx = -1;

    function showPiece(i) {
      const total = rows * cols;
      viewIdx = (i + total) % total;
      const r = Math.floor(viewIdx / cols), c = viewIdx % cols;
      const w = xs[c + 1] - xs[c], h = ys[r + 1] - ys[r];
      const s = CropView.hiSide(w, h) / Math.max(w, h); // 特别大的块缩小显示（下载仍是原尺寸）
      viewCanvas.width = Math.max(1, Math.round(w * s));
      viewCanvas.height = Math.max(1, Math.round(h * s));
      const ctx = viewCanvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, xs[c], ys[r], w, h, 0, 0, viewCanvas.width, viewCanvas.height);
      // 太小的块放大显示，方便看清（最长边至少 360px，超出窗口时自动缩小）
      const up = Math.max(1, 360 / Math.max(w, h));
      pieceW = w;
      pieceView.fit(w * up, h * up);
      $('splitViewTitle').textContent = `第 ${viewIdx + 1} / ${total} 张`;
      $('splitViewMeta').textContent = `第 ${r + 1} 行第 ${c + 1} 列 · ${w} × ${h} 像素`;
      const multi = total > 1;
      $('splitPrev').hidden = !multi; $('splitNext').hidden = !multi;
      container.querySelectorAll('.split-cell.current').forEach(el => el.classList.remove('current'));
      const cell = grid.children[viewIdx];
      if (cell) cell.classList.add('current');
    }
    function openViewer(i) {
      viewer.hidden = false;
      document.body.classList.add('split-noscroll');
      showPiece(i);
      $('splitViewClose').focus();
    }
    function closeViewer() {
      viewer.hidden = true;
      document.body.classList.remove('split-noscroll');
      const cell = grid.children[viewIdx];
      if (cell) { cell.classList.remove('current'); cell.focus(); }
    }

    grid.addEventListener('click', e => {
      const cell = e.target.closest('.split-cell');
      if (cell) openViewer(+cell.dataset.r * cols + +cell.dataset.c);
    });
    $('splitPrev').addEventListener('click', () => showPiece(viewIdx - 1));
    $('splitNext').addEventListener('click', () => showPiece(viewIdx + 1));
    $('splitViewClose').addEventListener('click', closeViewer);
    viewer.addEventListener('click', e => { if (e.target === viewer) closeViewer(); });
    $('splitViewDl').addEventListener('click', async () => {
      const type = formatSel.value, r = Math.floor(viewIdx / cols), c = viewIdx % cols;
      try {
        saveBlob(await pieceBlob(r, c, type), pieceName(r, c, FORMATS[type]));
      } catch (err) { alert(err.message); }
    });
    function onKey(e) {
      if (!container.isConnected) {
        document.removeEventListener('keydown', onKey);
        document.body.classList.remove('split-noscroll');
        return;
      }
      if (viewer.hidden) return;
      if (e.key === 'Escape') closeViewer();
      else if (e.key === 'ArrowLeft') { e.preventDefault(); showPiece(viewIdx - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); showPiece(viewIdx + 1); }
    }
    document.addEventListener('keydown', onKey);

    // 手机上左右滑动切换
    let touchX = null;
    viewer.addEventListener('touchstart', e => { touchX = e.touches.length === 1 && pieceView.zoom === 1 ? e.touches[0].clientX : null; }, { passive: true });
    viewer.addEventListener('touchend', e => {
      if (touchX === null) return;
      const dx = e.changedTouches[0].clientX - touchX;
      touchX = null;
      if (Math.abs(dx) > 50) showPiece(viewIdx + (dx < 0 ? 1 : -1));
    });

    zipBtn.addEventListener('click', async () => {
      if (!W) return;
      readInputs();
      const type = formatSel.value, ext = FORMATS[type];
      const total = rows * cols;
      zipBtn.disabled = true;
      try {
        statusEl.textContent = '正在准备…';
        await loadZip();
        const zip = new JSZip();
        let done = 0;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            zip.file(pieceName(r, c, ext), await pieceBlob(r, c, type));
            done++;
            statusEl.textContent = `正在切割 ${done} / ${total}…`;
          }
        }
        statusEl.textContent = '正在打包…';
        const blob = await zip.generateAsync({ type: 'blob' }); // 图片本身已压缩，直接存储即可
        saveBlob(blob, `${fileName}_${rows}x${cols}.zip`);
        statusEl.textContent = `已下载 ${total} 张图片（${fileName}_${rows}x${cols}.zip）`;
      } catch (err) {
        statusEl.textContent = '';
        alert(err.message || '打包失败，请重试');
      } finally {
        zipBtn.disabled = false;
      }
    });
  }

  MODULES.find(m => m.id === 'image').tools.push({
    id: 'split',
    name: '图片切割',
    desc: '按行 × 列把图片切成多张（如 2×3、1×20），可均匀切或拖动切割线自由切，可打包下载',
    render
  });
})();
