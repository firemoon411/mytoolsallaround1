/**
 * 图片处理 → 头像制作
 * 上传图片 → 圆形取景框预览（圆外变暗）→ 拖动调整位置、滚轮/滑块/双指调整大小
 * → 下载圆形对应的「正方形」图片（不是圆形透明图）。
 * 纯浏览器端处理，图片不会上传到任何服务器。
 */
(function () {
  const FORMATS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  const MAX_OUT = 4096;   // 「原图清晰度」时输出边长上限
  const FRAME_RATIO = 0.84; // 圆形取景框直径 / 编辑区边长
  const ZOOM_STEPS = 1000;  // 滑块精度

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
      <div class="crop-tool avt-tool">
        <label class="crop-drop" id="avtDrop">
          <input type="file" accept="image/*" id="avtFile" hidden>
          <div class="crop-drop-icon">🙂</div>
          <div><strong>点击选择图片</strong>，或把图片拖到这里</div>
          <div class="crop-hint">也可以直接 Ctrl+V 粘贴截图 · 图片只在你的浏览器里处理，不会上传</div>
        </label>

        <div class="crop-work" id="avtWork" hidden>
          <div class="crop-toolbar">
            <span class="crop-label">大小</span>
            <button type="button" class="crop-btn avt-zbtn" id="avtZoomOut" title="缩小">－</button>
            <input type="range" class="avt-zoom" id="avtZoom" min="0" max="${ZOOM_STEPS}" value="0" aria-label="缩放">
            <button type="button" class="crop-btn avt-zbtn" id="avtZoomIn" title="放大">＋</button>
            <button type="button" class="crop-btn" id="avtFill" title="图片刚好铺满圆形取景框">铺满</button>
            <button type="button" class="crop-btn" id="avtFit" title="整张图片都放进取景框">完整显示</button>
            <button type="button" class="crop-btn" id="avtRotate" title="顺时针旋转 90°">↻ 旋转</button>
            <button type="button" class="crop-btn" id="avtChange">换一张图片</button>
          </div>

          <div class="crop-compare">
            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>调整</strong>
                <span class="crop-pane-meta" id="avtOrigInfo"></span>
              </div>
              <div class="crop-pane-body avt-edit-body">
                <div class="avt-stage crop-checker" id="avtStage">
                  <canvas id="avtCanvas"></canvas>
                </div>
              </div>
              <div class="crop-hint">按住图片拖动调整位置；滚动鼠标滚轮、拖动上方滑块或在手机上双指缩放调整大小。圆圈里的内容就是头像。</div>
            </section>

            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>头像预览</strong>
                <span class="crop-pane-meta" id="avtOutInfo"></span>
              </div>
              <div class="crop-pane-body avt-preview-body">
                <div class="avt-previews">
                  <div class="avt-pv"><canvas class="avt-circle" id="avtPvL" width="400" height="400" style="width:200px;height:200px"></canvas><span>大</span></div>
                  <div class="avt-pv"><canvas class="avt-circle" id="avtPvM" width="192" height="192" style="width:96px;height:96px"></canvas><span>中</span></div>
                  <div class="avt-pv"><canvas class="avt-circle" id="avtPvS" width="96" height="96" style="width:48px;height:48px"></canvas><span>小</span></div>
                  <div class="avt-pv"><canvas class="avt-square" id="avtPvSq" width="240" height="240" style="width:120px;height:120px"></canvas><span>下载的正方形图片</span></div>
                </div>
              </div>
              <div class="crop-toolbar avt-opts">
                <label class="avt-opt">尺寸
                  <select id="avtSize">
                    <option value="0">原图清晰度</option>
                    <option value="1024">1024 × 1024</option>
                    <option value="512">512 × 512</option>
                    <option value="256">256 × 256</option>
                  </select>
                </label>
                <label class="avt-opt" id="avtBgWrap" hidden>空白处
                  <select id="avtBg">
                    <option value="#ffffff">白色</option>
                    <option value="transparent">透明（仅 PNG/WebP）</option>
                    <option value="#000000">黑色</option>
                  </select>
                </label>
              </div>
              <div class="crop-actions">
                <select id="avtFormat" aria-label="保存格式">
                  <option value="image/png">PNG（无损）</option>
                  <option value="image/jpeg">JPG（体积小）</option>
                  <option value="image/webp">WebP</option>
                </select>
                <button type="button" class="crop-btn primary" id="avtDownload">下载正方形头像</button>
              </div>
            </section>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('avtDrop'), fileInput = $('avtFile'), work = $('avtWork');
    const stage = $('avtStage'), canvas = $('avtCanvas'), ctx = canvas.getContext('2d');
    const zoomIn = $('avtZoom'), sizeSel = $('avtSize'), formatSel = $('avtFormat'), bgSel = $('avtBg');
    const pvs = [$('avtPvL'), $('avtPvM'), $('avtPvS'), $('avtPvSq')];

    // 预览底色：看清圆形边缘和透明的空白处
    CropView.bgBar(container.querySelector('.crop-compare'), () => [stage, ...pvs], '');

    const img = new Image();
    let fileName = 'image', objectUrl = null;
    let src = null;           // 当前方向的源图（旋转后是 canvas）
    let W = 0, H = 0;         // 源图尺寸
    let rot = 0;
    // 状态：scale = 取景框直径对应多少「框单位」/ 图片像素；cx, cy = 取景框中心对应的图片坐标
    // 统一用「取景框边长 = 1」的单位，和编辑区实际像素大小无关，窗口缩放不影响位置。
    let scale = 1, cx = 0, cy = 0, minScale = 1, maxScale = 1;
    let stageSize = 0;        // 编辑区 CSS 像素
    let pvTimer = 0;

    // ---------- 载入图片 ----------
    function loadFile(file) {
      if (!file || !file.type.startsWith('image/')) { alert('请选择图片文件'); return; }
      fileName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(file);
      img.onload = () => {
        drop.hidden = true; work.hidden = false;
        formatSel.value = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
        rot = 0;
        setSource();
      };
      img.onerror = () => alert('图片无法读取，请换一张试试');
      img.src = objectUrl;
    }

    function setSource() {
      if (rot === 0) {
        src = img; W = img.naturalWidth; H = img.naturalHeight;
      } else {
        const c = document.createElement('canvas');
        const sw = img.naturalWidth, sh = img.naturalHeight;
        c.width = rot % 180 ? sh : sw; c.height = rot % 180 ? sw : sh;
        const g = c.getContext('2d');
        g.translate(c.width / 2, c.height / 2);
        g.rotate(rot * Math.PI / 180);
        g.drawImage(img, -sw / 2, -sh / 2);
        src = c; W = c.width; H = c.height;
      }
      $('avtOrigInfo').textContent = `原图 ${W} × ${H} 像素`;
      // 铺满 = 短边刚好等于取景框；完整显示 = 长边刚好等于取景框
      minScale = 1 / Math.max(W, H);
      maxScale = Math.max(1 / Math.min(W, H) * 8, 1 / 32); // 最多放大到「铺满」的 8 倍，或 32 像素占满框
      fill();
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
    $('avtChange').addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });

    // ---------- 位置 / 大小 ----------
    const fillScale = () => 1 / Math.min(W, H);
    function clamp() {
      scale = Math.min(maxScale, Math.max(minScale, scale));
      // 图片比取景框大的方向：不能露出空白；比取景框小的方向：不能移出框
      const half = 0.5 / scale; // 取景框半边长（图片像素）
      const lim = (c, len) => len >= 2 * half
        ? Math.min(len - half, Math.max(half, c))
        : Math.min(half, Math.max(len - half, c));
      cx = lim(cx, W); cy = lim(cy, H);
    }
    function fill() { scale = fillScale(); cx = W / 2; cy = H / 2; update(); }
    function fit() { scale = minScale; cx = W / 2; cy = H / 2; update(); }
    $('avtFill').addEventListener('click', fill);
    $('avtFit').addEventListener('click', fit);
    $('avtRotate').addEventListener('click', () => { rot = (rot + 90) % 360; setSource(); });

    // 滑块用对数刻度，放大缩小手感一致
    const toSlider = s => Math.round(Math.log(s / minScale) / Math.log(maxScale / minScale) * ZOOM_STEPS);
    const fromSlider = v => minScale * Math.pow(maxScale / minScale, v / ZOOM_STEPS);

    // 以编辑区内某点（框单位，相对取景框中心）为中心缩放
    function zoomAt(newScale, fx = 0, fy = 0) {
      const px = cx + fx / scale, py = cy + fy / scale; // 该点对应的图片坐标
      scale = Math.min(maxScale, Math.max(minScale, newScale));
      cx = px - fx / scale; cy = py - fy / scale;
      update();
    }
    zoomIn.addEventListener('input', () => zoomAt(fromSlider(+zoomIn.value)));
    $('avtZoomIn').addEventListener('click', () => zoomAt(scale * 1.15));
    $('avtZoomOut').addEventListener('click', () => zoomAt(scale / 1.15));

    // 编辑区坐标 → 框单位（取景框中心为 0，框边长为 1）
    function toFrame(e) {
      const r = canvas.getBoundingClientRect();
      const frame = r.width * FRAME_RATIO;
      return [(e.clientX - r.left - r.width / 2) / frame, (e.clientY - r.top - r.height / 2) / frame];
    }

    canvas.addEventListener('wheel', e => {
      if (!W) return;
      e.preventDefault();
      const [fx, fy] = toFrame(e);
      zoomAt(scale * Math.exp(-e.deltaY * 0.0015), fx, fy);
    }, { passive: false });

    const pointers = new Map();
    let pinch = null;
    canvas.addEventListener('pointerdown', e => {
      if (!W) return;
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, toFrame(e));
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { dist: Math.hypot(a[0] - b[0], a[1] - b[1]), scale };
      }
      stage.classList.add('dragging');
    });
    canvas.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId)) return;
      const prev = pointers.get(e.pointerId);
      const cur = toFrame(e);
      pointers.set(e.pointerId, cur);
      if (pointers.size >= 2 && pinch) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        // 先按单指平移的一半移动，再以两指中点缩放
        cx -= (cur[0] - prev[0]) / 2 / scale; cy -= (cur[1] - prev[1]) / 2 / scale;
        if (pinch.dist > 0) zoomAt(pinch.scale * d / pinch.dist, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        else update();
      } else {
        cx -= (cur[0] - prev[0]) / scale; cy -= (cur[1] - prev[1]) / scale;
        update();
      }
    });
    const endPointer = e => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (!pointers.size) stage.classList.remove('dragging');
    };
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);

    // 键盘：方向键移动，+/- 缩放
    canvas.tabIndex = 0;
    canvas.addEventListener('keydown', e => {
      const step = (e.shiftKey ? 0.05 : 0.01) / scale;
      const k = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
      if (k) { cx += k[0]; cy += k[1]; update(); e.preventDefault(); }
      else if (e.key === '+' || e.key === '=') { zoomAt(scale * 1.1); e.preventDefault(); }
      else if (e.key === '-') { zoomAt(scale / 1.1); e.preventDefault(); }
    });

    // ---------- 绘制 ----------
    // 取景框对应的图片区域（图片像素，可能超出图片范围 = 空白处）
    function cropRect() {
      const side = 1 / scale;
      return { x: cx - side / 2, y: cy - side / 2, side };
    }
    const hasGap = () => { const r = cropRect(); return r.x < -1e-6 || r.y < -1e-6 || r.x + r.side > W + 1e-6 || r.y + r.side > H + 1e-6; };

    function drawCrop(g, size, bg) {
      const r = cropRect();
      const k = size / r.side;
      g.clearRect(0, 0, size, size);
      if (bg && bg !== 'transparent') { g.fillStyle = bg; g.fillRect(0, 0, size, size); }
      g.imageSmoothingQuality = 'high';
      g.drawImage(src, -r.x * k, -r.y * k, W * k, H * k);
    }

    function drawStage() {
      const dpr = window.devicePixelRatio || 1;
      const size = stage.clientWidth;
      if (!size) return;
      if (size !== stageSize || canvas.width !== Math.round(size * dpr)) {
        stageSize = size;
        canvas.width = canvas.height = Math.round(size * dpr);
        canvas.style.width = canvas.style.height = size + 'px';
      }
      const S = canvas.width, frame = S * FRAME_RATIO, k = frame * scale; // 屏幕像素 / 图片像素
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, S, S);
      if (hasGap() && bgSel.value !== 'transparent') { ctx.fillStyle = bgSel.value; ctx.fillRect(0, 0, S, S); }
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, S / 2 - cx * k, S / 2 - cy * k, W * k, H * k);
      // 圆外变暗
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      ctx.beginPath();
      ctx.rect(0, 0, S, S);
      ctx.arc(S / 2, S / 2, frame / 2, 0, Math.PI * 2, true);
      ctx.fill('evenodd');
      // 正方形范围（下载区域）淡色虚线
      ctx.setLineDash([6 * dpr, 5 * dpr]);
      ctx.strokeStyle = 'rgba(255,255,255,.5)';
      ctx.lineWidth = 1 * dpr;
      ctx.strokeRect(S / 2 - frame / 2, S / 2 - frame / 2, frame, frame);
      ctx.setLineDash([]);
      // 圆形边框
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.arc(S / 2, S / 2, frame / 2, 0, Math.PI * 2);
      ctx.stroke();
    }

    function outSize() {
      const v = +sizeSel.value;
      return v || Math.max(16, Math.min(MAX_OUT, Math.round(1 / scale)));
    }

    function drawPreviews() {
      const bg = bgSel.value;
      pvs.forEach(c => drawCrop(c.getContext('2d'), c.width, bg));
    }

    function update() {
      if (!W) return;
      clamp();
      zoomIn.value = toSlider(scale);
      drawStage();
      const gap = hasGap();
      $('avtBgWrap').hidden = !gap;
      const n = outSize();
      const real = Math.round(1 / scale);
      $('avtOutInfo').textContent = `下载 ${n} × ${n} 像素` + (!+sizeSel.value && real > MAX_OUT ? `（原图区域 ${real}，已缩小）` : '');
      // 预览稍微节流，拖动时保持流畅
      if (!pvTimer) pvTimer = requestAnimationFrame(() => { pvTimer = 0; drawPreviews(); });
    }

    sizeSel.addEventListener('change', update);
    bgSel.addEventListener('change', update);
    formatSel.addEventListener('change', () => {
      if (formatSel.value === 'image/jpeg' && bgSel.value === 'transparent') bgSel.value = '#ffffff';
      update();
    });
    const ro = new ResizeObserver(() => {
      if (!container.isConnected) { ro.disconnect(); return; }
      if (W && stage.clientWidth !== stageSize) drawStage();
    });
    ro.observe(stage);

    // ---------- 下载 ----------
    $('avtDownload').addEventListener('click', () => {
      if (!W) return;
      const type = formatSel.value, n = outSize();
      let bg = hasGap() ? bgSel.value : null;
      if (type === 'image/jpeg' && (!bg || bg === 'transparent')) bg = '#ffffff';
      const out = document.createElement('canvas');
      out.width = out.height = n;
      drawCrop(out.getContext('2d'), n, bg);
      out.toBlob(b => {
        if (!b) { alert('导出失败，请换一种格式试试'); return; }
        saveBlob(b, `${fileName}_avatar.${FORMATS[type]}`);
      }, type, 0.92);
    });
  }

  MODULES.find(m => m.id === 'image').tools.push({
    id: 'avatar',
    name: '头像制作',
    desc: '圆形预览，拖动、缩放调整位置大小，下载正方形头像',
    render
  });
})();
