/**
 * 图片处理 → 图片裁剪
 * 纯浏览器端处理，图片不会上传到任何服务器。
 */
(function () {
  const RATIOS = [
    { label: '自由', value: 0 },
    { label: '原图比例', value: 'orig' },
    { label: '1:1', value: 1 },
    { label: '4:3', value: 4 / 3 },
    { label: '3:4', value: 3 / 4 },
    { label: '16:9', value: 16 / 9 },
    { label: '9:16', value: 9 / 16 },
    { label: '3:2', value: 3 / 2 },
    { label: '2:3', value: 2 / 3 }
  ];
  const FORMATS = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp'
  };
  const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  const MIN = 1; // 最小选区（原图像素）

  // 找出 src（图片/位图/画布，尺寸 W×H）四周与背景色相近（或透明）的边，返回内容区域（原图像素），找不到返回 null
  function detectBorder(src, W, H, tol) {
    const s = Math.min(1, 2000 / Math.max(W, H)); // 大图先缩小再分析，速度更快
    const w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const px = (x, y) => { const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; };

    // 背景色：四个角里最多角都相近的那个颜色
    const corners = [px(0, 0), px(w - 1, 0), px(0, h - 1), px(w - 1, h - 1)];
    const t = tol * 2.55;
    const near = (a, b) => (a[3] < 16 && b[3] < 16) ||
      (Math.abs(a[0] - b[0]) <= t && Math.abs(a[1] - b[1]) <= t &&
       Math.abs(a[2] - b[2]) <= t && Math.abs(a[3] - b[3]) <= t);
    let bg = corners[0], best = -1;
    corners.forEach(c => {
      const n = corners.filter(o => near(c, o)).length;
      if (n > best) { best = n; bg = c; }
    });

    const isBg = (x, y) => {
      const i = (y * w + x) * 4;
      return near(bg, [d[i], d[i + 1], d[i + 2], d[i + 3]]);
    };
    // 与背景色的平均差（透明像素不计）
    const diff = (x, y) => {
      const i = (y * w + x) * 4;
      if (bg[3] < 16 && d[i + 3] < 16) return 0;
      return Math.max((Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2])) / 3, Math.abs(d[i + 3] - bg[3]));
    };
    // 真正的边框颜色很平：整行/整列的平均色差要小，避免把天空、渐变这类缓慢变化的画面当成边框
    const flat = Math.max(4, t * 0.15);
    // 一行/一列里“非背景”像素不超过 0.3% 就算作边框，避免噪点、压缩杂色干扰
    const rowIsBg = y => {
      let bad = 0, sum = 0;
      const lim = Math.max(1, w * 0.003);
      for (let x = 0; x < w; x++) { if (!isBg(x, y) && ++bad > lim) return false; sum += diff(x, y); }
      return sum / w <= flat;
    };
    const colIsBg = (x, y0, y1) => {
      let bad = 0, sum = 0;
      const n = y1 - y0 + 1, lim = Math.max(1, n * 0.003);
      for (let y = y0; y <= y1; y++) { if (!isBg(x, y) && ++bad > lim) return false; sum += diff(x, y); }
      return sum / n <= flat;
    };
    // 边框和内容之间应该有明显的分界；内容第一行/列和背景差别很小，说明是渐变（如天空），不算边框
    const rowMean = y => { let sum = 0; for (let x = 0; x < w; x++) sum += diff(x, y); return sum / w; };
    const colMean = (x, y0, y1) => { let sum = 0; for (let y = y0; y <= y1; y++) sum += diff(x, y); return sum / (y1 - y0 + 1); };
    // 压缩图的边缘常有 1~2 行过渡色，所以往里多看几行
    const sharpNear = (mean, from, dir, limit) => {
      const look = Math.max(3, Math.round(limit * 0.005));
      for (let k = 0; k < look; k++) {
        const i = from + dir * k;
        if (i < 0 || i >= limit) break;
        if (mean(i) > flat * 2.5) return true;
      }
      return false;
    };

    let top = 0, bottom = h - 1;
    while (top < h && rowIsBg(top)) top++;
    if (top >= h) return null; // 整张图都是同一种颜色
    while (bottom > top && rowIsBg(bottom)) bottom--;
    if (top > 0 && !sharpNear(rowMean, top, 1, h)) top = 0;
    if (bottom < h - 1 && !sharpNear(rowMean, bottom, -1, h)) bottom = h - 1;
    let left = 0, right = w - 1;
    while (left < w && colIsBg(left, top, bottom)) left++;
    while (right > left && colIsBg(right, top, bottom)) right--;
    const colM = x => colMean(x, top, bottom);
    if (left > 0 && !sharpNear(colM, left, 1, w)) left = 0;
    if (right < w - 1 && !sharpNear(colM, right, -1, w)) right = w - 1;

    const x0 = Math.max(0, Math.floor(left / s)), y0 = Math.max(0, Math.floor(top / s));
    const x1 = Math.min(W, Math.ceil((right + 1) / s)), y1 = Math.min(H, Math.ceil((bottom + 1) / s));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  window.cropDetectBorder = detectBorder; // 批量去边也用它

  // 顶部切换：单张裁剪 / 批量去边
  function render(container) {
    container.innerHTML = `
      <div class="crop-modes" role="tablist">
        <button type="button" class="active" data-mode="single">单张裁剪</button>
        <button type="button" data-mode="batch">批量去边</button>
      </div>
      <div data-pane="single"></div>
      <div data-pane="batch" hidden></div>`;
    const panes = {
      single: container.querySelector('[data-pane="single"]'),
      batch: container.querySelector('[data-pane="batch"]')
    };
    renderSingle(panes.single);
    let batchReady = false;
    container.querySelector('.crop-modes').addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const mode = btn.dataset.mode;
      container.querySelectorAll('.crop-modes button').forEach(b => b.classList.toggle('active', b === btn));
      Object.entries(panes).forEach(([k, el]) => { el.hidden = k !== mode; });
      if (mode === 'batch' && !batchReady) { batchReady = true; window.cropBatchRender(panes.batch); }
    });
  }

  function renderSingle(container) {
    container.innerHTML = `
      <div class="crop-tool">
        <label class="crop-drop" id="cropDrop">
          <input type="file" accept="image/*" id="cropFile" hidden>
          <div class="crop-drop-icon">🖼️</div>
          <div><strong>点击选择图片</strong>，或把图片拖到这里</div>
          <div class="crop-hint">也可以直接 Ctrl+V 粘贴截图 · 图片只在你的浏览器里处理，不会上传</div>
        </label>

        <div class="crop-work" id="cropWork" hidden>
          <div class="crop-toolbar">
            <span class="crop-label">旋转</span>
            <button type="button" class="crop-btn" id="cropRotL" title="逆时针旋转 90°">左转 90°</button>
            <button type="button" class="crop-btn" id="cropRotR" title="顺时针旋转 90°">右转 90°</button>
            <button type="button" class="crop-btn" id="cropFlipH" title="左右镜像">水平翻转</button>
            <button type="button" class="crop-btn" id="cropFlipV" title="上下镜像">垂直翻转</button>
            <label class="crop-tol">微调角度
              <input type="range" id="cropAngle" min="-45" max="45" step="0.5" value="0">
              <input type="number" id="cropAngleNum" class="crop-angle-num" min="-45" max="45" step="0.1" value="0"> °
            </label>
            <button type="button" class="crop-btn" id="cropRotReset">还原方向</button>
          </div>

          <div class="crop-toolbar">
            <span class="crop-label">比例</span>
            <div class="crop-ratios" id="cropRatios">
              ${RATIOS.map((r, i) => `<button type="button" data-i="${i}" class="${i === 0 ? 'active' : ''}">${r.label}</button>`).join('')}
            </div>
          </div>

          <div class="crop-toolbar">
            <span class="crop-label">选区</span>
            <div class="crop-fields">
              <label>X <input type="number" min="0" data-k="x"></label>
              <label>Y <input type="number" min="0" data-k="y"></label>
              <label>宽 <input type="number" min="1" data-k="w"></label>
              <label>高 <input type="number" min="1" data-k="h"></label>
            </div>
            <button type="button" class="crop-btn" id="cropReset">重置选区</button>
            <button type="button" class="crop-btn" id="cropChange">换一张图片</button>
          </div>

          <div class="crop-toolbar">
            <span class="crop-label">边框</span>
            <button type="button" class="crop-btn primary" id="cropAuto">✨ 自动识别边框</button>
            <label class="crop-tol">灵敏度
              <input type="range" id="cropTol" min="0" max="100" value="30">
              <span id="cropTolVal">30</span>
            </label>
            <span class="crop-auto-msg" id="cropAutoMsg">自动去掉图片四周的纯色（白边、黑边等）或透明边</span>
          </div>

          <div class="crop-toolbar">
            <span class="crop-label">去边</span>
            <div class="crop-fields crop-margins" id="cropMargins">
              <label>上 <input type="number" min="0" step="1" data-side="top"> px</label>
              <label>下 <input type="number" min="0" step="1" data-side="bottom"> px</label>
              <label>左 <input type="number" min="0" step="1" data-side="left"> px</label>
              <label>右 <input type="number" min="0" step="1" data-side="right"> px</label>
            </div>
            <label class="crop-check"><input type="checkbox" id="cropSameV"> 上下相同</label>
            <label class="crop-check"><input type="checkbox" id="cropSameH"> 左右相同</label>
            <label class="crop-check"><input type="checkbox" id="cropSame"> 四边相同</label>
            <span class="crop-auto-msg">直接填写上下左右各去掉多少像素，和选框实时同步</span>
          </div>

          <div class="crop-toolbar">
            <span class="crop-label">背景</span>
            <div id="cropBgs"></div>
            <span class="crop-auto-msg">换一种底色，更容易看清裁剪后的边缘（透明部分也会显示成这个颜色，下载的图片不受影响）</span>
          </div>

          <div class="crop-compare">
            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>原图</strong>
                <span class="crop-pane-meta" id="cropOrigInfo"></span>
              </div>
              <div id="cropZoomO"></div>
              <div class="crop-pane-body" id="cropOrigView">
                <div class="crop-stage" id="cropStage">
                  <canvas id="cropImg" aria-label="待裁剪图片"></canvas>
                  <div class="crop-mask"><div class="crop-hole" id="cropHole"></div></div>
                  <div class="crop-box" id="cropBox">
                    ${HANDLES.map(h => `<span class="crop-handle h-${h}" data-h="${h}"></span>`).join('')}
                  </div>
                </div>
              </div>
              <div class="crop-hint">在图片上拖动可框选新区域；拖动选框可移动；拖动边角可调整大小。<br>滚轮或双指捏合可放大；放大后按住空格（或鼠标中键、或在图片外的空白处）拖动来移动画面。</div>
            </section>

            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>裁剪结果</strong>
                <span class="crop-pane-meta" id="cropInfo"></span>
              </div>
              <div id="cropZoomR"></div>
              <div class="crop-pane-body crop-checker" id="cropResView">
                <div class="crop-res-stage" id="cropResStage"><canvas id="cropPreview"></canvas></div>
              </div>
              <div class="crop-hint">滚轮或双指捏合放大，按住拖动移动画面，双击放大 / 还原。放大到 200% 以上会显示清晰的像素格，方便检查边缘。</div>
              <div class="crop-actions">
                <select id="cropFormat" aria-label="保存格式">
                  <option value="image/png">PNG（无损）</option>
                  <option value="image/jpeg">JPG（体积小）</option>
                  <option value="image/webp">WebP</option>
                </select>
                <button type="button" class="crop-btn primary" id="cropDownload">下载裁剪结果</button>
              </div>
            </section>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('cropDrop'), fileInput = $('cropFile'), work = $('cropWork');
    const stage = $('cropStage'), img = $('cropImg'), box = $('cropBox');
    const info = $('cropInfo'), preview = $('cropPreview'), formatSel = $('cropFormat');
    const fields = container.querySelectorAll('.crop-fields:not(.crop-margins) input');
    const margins = container.querySelectorAll('#cropMargins input');
    const sameBox = $('cropSame'), sameV = $('cropSameV'), sameH = $('cropSameH');

    // ---------- 放大查看 / 背景颜色 ----------
    const origView = window.CropView.zoomable({
      viewport: $('cropOrigView'), stage, bar: $('cropZoomO'),
      pixelW: () => W,
      canPan: e => !stage.contains(e.target) // 原图里拖动是框选，图片外的空白处才拖动画面
    });
    const resView = window.CropView.zoomable({
      viewport: $('cropResView'), stage: $('cropResStage'), bar: $('cropZoomR'),
      pixelW: () => (rect ? rounded().w : 0),
      onChange: z => { if ((z > 1 && !drag) !== previewHi) schedulePreview(); }
    });
    window.CropView.bgPicker($('cropBgs'), () => [$('cropResView'), $('cropOrigView'), stage]);

    const srcImg = new Image();     // 原始图片（未旋转）
    // img 是旋转/翻转后的画布，后面所有裁剪、识别、预览、下载都以它为准
    let W = 0, H = 0;               // 旋转/翻转后的尺寸
    let rect = null;                // 选区（原图像素）{x,y,w,h}
    let ratio = 0;                  // 0 = 自由
    let fileName = 'image';
    let objectUrl = null;
    let drag = null;
    let previewQueued = false;

    // ---------- 载入图片 ----------
    function loadFile(file) {
      if (!file || !file.type.startsWith('image/')) {
        alert('请选择图片文件');
        return;
      }
      fileName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(file);
      srcImg.onload = () => {
        tf = { rot: 0, angle: 0, flip: false };
        syncAngle();
        renderTransform();
        drop.hidden = true; work.hidden = false;
        origView.reset(); resView.reset();
        if (file.type === 'image/jpeg') formatSel.value = 'image/jpeg';
        else if (file.type === 'image/webp') formatSel.value = 'image/webp';
        else formatSel.value = 'image/png';
        resetRect();
      };
      srcImg.onerror = () => alert('图片无法读取，请换一张试试');
      srcImg.src = objectUrl;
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
      if (container.hidden) return; // 当前在「批量去边」
      const item = [...(e.clipboardData || {}).items || []].find(i => i.type.startsWith('image/'));
      if (item) loadFile(item.getAsFile());
    }
    document.addEventListener('paste', onPaste);

    $('cropChange').addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });
    $('cropReset').addEventListener('click', resetRect);

    // ---------- 旋转 / 翻转 ----------
    // 最终画面 = 旋转(rot + angle) ∘ 水平镜像(flip) ∘ 原图
    // 垂直翻转 = 旋转 180° ∘ 水平翻转，所以只需记一个 flip
    let tf = { rot: 0, angle: 0, flip: false };
    const angleRange = $('cropAngle'), angleNum = $('cropAngleNum');

    function renderTransform() {
      const w0 = srcImg.naturalWidth, h0 = srcImg.naturalHeight;
      const t = ((tf.rot % 360) + 360) % 360;
      let w, h;
      if (tf.angle === 0) { // 90° 的倍数：尺寸精确，不会多出空白
        [w, h] = t % 180 ? [h0, w0] : [w0, h0];
      } else {
        const a = (t + tf.angle) * Math.PI / 180;
        const c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
        w = Math.ceil(w0 * c + h0 * s - 1e-6); h = Math.ceil(w0 * s + h0 * c - 1e-6);
      }
      img.width = w; img.height = h; // 同时清空画布
      const ctx = img.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate((t + tf.angle) * Math.PI / 180);
      if (tf.flip) ctx.scale(-1, 1);
      ctx.drawImage(srcImg, -w0 / 2, -h0 / 2);
      ctx.restore();
      W = w; H = h;
      if (origView.zoom > 1) origView.apply();
    }

    // 微调角度后四角会多出透明空白：求画面内不含空白的最大矩形（保持旋转前的宽高比，居中）
    function innerArea() {
      if (!tf.angle) return { x: 0, y: 0, w: W, h: H };
      const t = ((tf.rot % 360) + 360) % 360;
      const [w0, h0] = t % 180 ? [srcImg.naturalHeight, srcImg.naturalWidth] : [srcImg.naturalWidth, srcImg.naturalHeight];
      const a = tf.angle * Math.PI / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
      const k = Math.min(w0 / (w0 * c + h0 * s), h0 / (w0 * s + h0 * c));
      const w = Math.floor(w0 * k), h = Math.floor(h0 * k);
      return { x: (W - w) / 2, y: (H - h) / 2, w, h };
    }

    function syncAngle() {
      angleRange.value = tf.angle;
      if (document.activeElement !== angleNum) angleNum.value = +tf.angle.toFixed(1);
    }

    // 90° 旋转 / 翻转：选框跟着画面一起转，保留已经框好的区域
    function applyTurn(change, mapRect) {
      if (!W) return;
      const oldW = W, oldH = H, r0 = rect;
      change();
      syncAngle();
      renderTransform();
      const r = mapRect(r0, oldW, oldH);
      // 固定比例（不是 1:1、不是原图比例）转 90° 后选框比例就不对了，重新生成
      const fixed = ratio && ratio !== 'orig' && Math.abs(r.w / r.h - currentRatio()) > 0.01;
      if (fixed) resetRect(); else { rect = r; update(); }
    }

    $('cropRotR').addEventListener('click', () => applyTurn(
      () => { tf.rot += 90; },
      (r, w, h) => ({ x: h - r.y - r.h, y: r.x, w: r.h, h: r.w })));
    $('cropRotL').addEventListener('click', () => applyTurn(
      () => { tf.rot -= 90; },
      (r, w) => ({ x: r.y, y: w - r.x - r.w, w: r.h, h: r.w })));
    $('cropFlipH').addEventListener('click', () => applyTurn(
      () => { tf.flip = !tf.flip; tf.rot = -tf.rot; tf.angle = -tf.angle; },
      (r, w) => ({ ...r, x: w - r.x - r.w })));
    $('cropFlipV').addEventListener('click', () => applyTurn(
      () => { tf.flip = !tf.flip; tf.rot = 180 - tf.rot; tf.angle = -tf.angle; },
      (r, w, h) => ({ ...r, y: h - r.y - r.h })));

    let angleQueued = false;
    function setAngle(v) {
      if (!W) return;
      tf.angle = clamp(Math.round((+v || 0) * 10) / 10, -45, 45);
      syncAngle();
      if (angleQueued) return;
      angleQueued = true;
      requestAnimationFrame(() => { // 拖动滑块时每帧最多重画一次
        angleQueued = false;
        renderTransform();
        resetRect(); // 选框自动避开四角空白
      });
    }
    angleRange.addEventListener('input', () => setAngle(angleRange.value));
    angleNum.addEventListener('input', () => { if (angleNum.value !== '' && angleNum.value !== '-') setAngle(angleNum.value); });
    angleNum.addEventListener('change', () => { setAngle(angleNum.value); angleNum.value = +tf.angle.toFixed(1); });

    $('cropRotReset').addEventListener('click', () => {
      if (!W) return;
      tf = { rot: 0, angle: 0, flip: false };
      syncAngle();
      renderTransform();
      resetRect();
    });

    // ---------- 比例 ----------
    function currentRatio() {
      if (ratio !== 'orig') return ratio;
      const A = innerArea(); // 原图比例：按转正后的画面算
      return A.w / A.h;
    }

    $('cropRatios').addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      container.querySelectorAll('#cropRatios button').forEach(b => b.classList.toggle('active', b === btn));
      ratio = RATIOS[+btn.dataset.i].value;
      if (W) resetRect();
    });

    // ---------- 自动识别边框 ----------
    const tolInput = $('cropTol');
    tolInput.addEventListener('input', () => { $('cropTolVal').textContent = tolInput.value; });

    function setRatioFree() {
      ratio = 0;
      container.querySelectorAll('#cropRatios button').forEach(b => b.classList.toggle('active', b.dataset.i === '0'));
    }

    $('cropAuto').addEventListener('click', () => {
      const msg = $('cropAutoMsg');
      const r = detectBorder(img, W, H, +tolInput.value);
      if (!r) { msg.textContent = '整张图几乎是同一种颜色，没有找到内容'; return; }
      if (r.x === 0 && r.y === 0 && r.w === W && r.h === H) {
        msg.textContent = '没有发现可去除的边框，可以调高灵敏度再试';
        return;
      }
      setRatioFree();
      rect = r;
      update();
      msg.textContent = `已去掉边框：上 ${r.y}、下 ${H - r.y - r.h}、左 ${r.x}、右 ${W - r.x - r.w} px。不满意可以调灵敏度，或在下面「去边」里逐边修改`;
    });

    // 按当前比例生成居中的最大选区（自由比例时为整张图；微调过角度时避开四角空白）
    function resetRect() {
      const r = currentRatio();
      const A = innerArea();
      let w = A.w, h = A.h;
      if (r) {
        if (A.w / A.h > r) { h = A.h; w = h * r; } else { w = A.w; h = w / r; }
      }
      rect = { x: (W - w) / 2, y: (H - h) / 2, w, h };
      update();
    }

    // ---------- 选区计算 ----------
    const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

    // 以 (ax, ay) 为固定点，拖到 (px, py) 形成的矩形
    function cornerRect(ax, ay, px, py, r) {
      const sx = px >= ax ? 1 : -1, sy = py >= ay ? 1 : -1;
      const maxW = sx > 0 ? W - ax : ax, maxH = sy > 0 ? H - ay : ay;
      let w = Math.min(Math.abs(px - ax), maxW);
      let h = Math.min(Math.abs(py - ay), maxH);
      if (r) {
        w = Math.min(Math.max(w, h * r), maxW, maxH * r);
        h = w / r;
      }
      w = Math.max(w, MIN); h = Math.max(h, MIN);
      return { x: sx > 0 ? ax : ax - w, y: sy > 0 ? ay : ay - h, w, h };
    }

    function resize(r0, hnd, p, r) {
      const right = r0.x + r0.w, bottom = r0.y + r0.h;
      if (hnd.length === 2) {
        const ax = hnd.includes('w') ? right : r0.x;
        const ay = hnd.includes('n') ? bottom : r0.y;
        return cornerRect(ax, ay, p.x, p.y, r);
      }
      if (hnd === 'e' || hnd === 'w') {
        let w = hnd === 'e' ? clamp(p.x - r0.x, MIN, W - r0.x) : clamp(right - p.x, MIN, right);
        let h = r0.h, y = r0.y;
        if (r) {
          const cy = r0.y + r0.h / 2, maxH = 2 * Math.min(cy, H - cy);
          h = w / r;
          if (h > maxH) { h = maxH; w = h * r; }
          y = cy - h / 2;
        }
        return { x: hnd === 'e' ? r0.x : right - w, y, w, h };
      }
      // n / s
      let h = hnd === 's' ? clamp(p.y - r0.y, MIN, H - r0.y) : clamp(bottom - p.y, MIN, bottom);
      let w = r0.w, x = r0.x;
      if (r) {
        const cx = r0.x + r0.w / 2, maxW = 2 * Math.min(cx, W - cx);
        w = h * r;
        if (w > maxW) { w = maxW; h = w / r; }
        x = cx - w / 2;
      }
      return { x, y: hnd === 's' ? r0.y : bottom - h, w, h };
    }

    // ---------- 鼠标 / 触摸 ----------
    function toImage(e) {
      const b = img.getBoundingClientRect();
      return {
        x: clamp((e.clientX - b.left) * W / b.width, 0, W),
        y: clamp((e.clientY - b.top) * H / b.height, 0, H)
      };
    }

    stage.addEventListener('pointerdown', e => {
      if (!W || e.button > 0) return;
      e.preventDefault();
      const p = toImage(e);
      const h = e.target.dataset.h;
      // 选框是整张图时无处可移动，直接在图上拖动即为框选新区域
      const full = rect.w >= W - 0.5 && rect.h >= H - 0.5;
      let mode = h ? 'resize' : (e.target === box && !full ? 'move' : 'new');
      drag = { mode, h, start: p, r0: { ...rect } };
      stage.setPointerCapture(e.pointerId);
    });

    stage.addEventListener('pointermove', e => {
      if (!drag) return;
      if (origView.isPinching()) { // 第二根手指放下 = 捏合缩放，取消这次框选
        rect = drag.r0; drag = null; update();
        return;
      }
      const p = toImage(e);
      const r = currentRatio();
      const { mode, r0, start } = drag;
      if (mode === 'move') {
        rect = {
          ...r0,
          x: clamp(r0.x + p.x - start.x, 0, W - r0.w),
          y: clamp(r0.y + p.y - start.y, 0, H - r0.h)
        };
      } else if (mode === 'resize') {
        rect = resize(r0, drag.h, p, r);
      } else {
        // 新框选：移动足够距离后才生效，避免误点清掉选区
        if (!drag.moved && Math.abs(p.x - start.x) < 2 && Math.abs(p.y - start.y) < 2) return;
        drag.moved = true;
        rect = cornerRect(start.x, start.y, p.x, p.y, r);
      }
      update();
    });

    const endDrag = () => {
      if (!drag) return;
      drag = null;
      if (resView.zoom > 1) schedulePreview(); // 拖动时结果是低清预览，松手后换成清晰的
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    // ---------- 数值输入 ----------
    fields.forEach(input => input.addEventListener('change', () => {
      const v = { ...rect };
      fields.forEach(f => { v[f.dataset.k] = Math.round(+f.value || 0); });
      const r = currentRatio();
      v.w = clamp(v.w, MIN, W); v.h = clamp(v.h, MIN, H);
      if (r) {
        if (input.dataset.k === 'h') v.w = v.h * r; else v.h = v.w / r;
        if (v.w > W) { v.w = W; v.h = W / r; }
        if (v.h > H) { v.h = H; v.w = H * r; }
      }
      v.x = clamp(v.x, 0, W - v.w); v.y = clamp(v.y, 0, H - v.h);
      rect = v;
      update();
    }));

    // ---------- 上下左右去边（像素） ----------
    function currentMargins() {
      const c = rounded();
      return { top: c.y, left: c.x, bottom: H - c.y - c.h, right: W - c.x - c.w };
    }

    function applyMargins(m) {
      // 至少保留 1 像素
      m.top = clamp(m.top, 0, H - 1); m.bottom = clamp(m.bottom, 0, H - 1 - m.top);
      m.left = clamp(m.left, 0, W - 1); m.right = clamp(m.right, 0, W - 1 - m.left);
      if (ratio) setRatioFree(); // 逐边去除后比例不再固定
      rect = { x: m.left, y: m.top, w: W - m.left - m.right, h: H - m.top - m.bottom };
      update();
    }

    function onMarginInput(input, final) {
      if (!W) return;
      if (input.value === '' && !final) return; // 正在输入，先不处理
      const v = Math.max(0, Math.round(+input.value || 0));
      let m = currentMargins();
      if (sameBox.checked) {
        const lim = Math.min(Math.floor((W - 1) / 2), Math.floor((H - 1) / 2));
        const u = Math.min(v, lim);
        m = { top: u, bottom: u, left: u, right: u };
      } else {
        const side = input.dataset.side;
        const vertical = side === 'top' || side === 'bottom';
        const pair = vertical ? sameV.checked : sameH.checked;
        const size = vertical ? H : W;
        const other = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }[side];
        if (pair) {
          // 上下（或左右）相同：两边一起改，至少保留 1 像素
          const u = Math.min(v, Math.floor((size - 1) / 2));
          m[side] = u; m[other] = u;
        } else {
          // 改哪边就优先保证哪边，另一侧必要时让出空间
          m[side] = Math.min(v, size - 1);
          m[other] = Math.min(m[other], size - 1 - m[side]);
        }
      }
      applyMargins(m);
      if (final) margins.forEach(f => { f.value = currentMargins()[f.dataset.side]; });
    }

    margins.forEach(input => {
      input.addEventListener('input', () => onMarginInput(input, false));
      input.addEventListener('change', () => onMarginInput(input, true));
    });

    const marginInput = side => container.querySelector(`#cropMargins input[data-side="${side}"]`);

    // 四边相同 = 上下相同 + 左右相同 + 上 = 左
    sameBox.addEventListener('change', () => {
      if (sameBox.checked) { sameV.checked = true; sameH.checked = true; }
      if (sameBox.checked && W) onMarginInput(marginInput('top'), true); // 以「上」的数值统一四边
    });
    sameV.addEventListener('change', () => {
      if (!sameV.checked) sameBox.checked = false;
      else if (W) onMarginInput(marginInput('top'), true); // 以「上」的数值统一上下
    });
    sameH.addEventListener('change', () => {
      if (!sameH.checked) sameBox.checked = false;
      else if (W) onMarginInput(marginInput('left'), true); // 以「左」的数值统一左右
    });

    // ---------- 显示 ----------
    function rounded() {
      const x = Math.round(rect.x), y = Math.round(rect.y);
      return {
        x, y,
        w: Math.max(1, Math.min(Math.round(rect.w), W - x)),
        h: Math.max(1, Math.min(Math.round(rect.h), H - y))
      };
    }

    function update() {
      [box, $('cropHole')].forEach(el => {
        el.style.left = (rect.x / W * 100) + '%';
        el.style.top = (rect.y / H * 100) + '%';
        el.style.width = (rect.w / W * 100) + '%';
        el.style.height = (rect.h / H * 100) + '%';
      });
      const c = rounded();
      $('cropOrigInfo').textContent = `${W} × ${H} px`;
      info.textContent = `${c.w} × ${c.h} px`;
      fields.forEach(f => { if (document.activeElement !== f) f.value = c[f.dataset.k]; });
      const m = { top: c.y, left: c.x, bottom: H - c.y - c.h, right: W - c.x - c.w };
      margins.forEach(f => { if (document.activeElement !== f) f.value = m[f.dataset.side]; });
      schedulePreview();
    }

    function schedulePreview() {
      if (previewQueued) return;
      previewQueued = true;
      requestAnimationFrame(() => { previewQueued = false; drawPreview(); });
    }

    // 平时预览最长边 1000px；结果图放大查看时换成原始像素（太大的图有上限）
    let previewHi = false;
    function drawPreview() {
      const c = rounded();
      previewHi = resView.zoom > 1 && !drag;
      const s = previewHi
        ? Math.min(1, 8192 / Math.max(c.w, c.h), Math.sqrt(40e6 / (c.w * c.h)))
        : Math.min(1, 1000 / Math.max(c.w, c.h));
      preview.width = Math.max(1, Math.round(c.w * s));
      preview.height = Math.max(1, Math.round(c.h * s));
      const ctx = preview.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, c.x, c.y, c.w, c.h, 0, 0, preview.width, preview.height);
      if (resView.zoom > 1) resView.apply(); // 选区变了，重新限制拖动范围、更新比例
    }

    // ---------- 下载 ----------
    $('cropDownload').addEventListener('click', () => {
      const c = rounded();
      const type = formatSel.value;
      const canvas = document.createElement('canvas');
      canvas.width = c.w; canvas.height = c.h;
      const ctx = canvas.getContext('2d');
      if (type === 'image/jpeg') { // JPG 不支持透明，透明部分填白色
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.w, c.h);
      }
      ctx.drawImage(img, c.x, c.y, c.w, c.h, 0, 0, c.w, c.h);
      canvas.toBlob(blob => {
        if (!blob) { alert('导出失败，请换一种格式试试'); return; }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${fileName}_cropped.${FORMATS[type]}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }, type, 0.92);
    });
  }

  MODULES.find(m => m.id === 'image').tools.push({
    id: 'crop',
    name: '图片裁剪',
    desc: '拖拽框选裁剪区域，支持常用比例、旋转和翻转；可批量自动去除边框',
    render
  });
})();
