/**
 * 图片处理 → 图片模糊
 * 高斯模糊 / 马赛克 / 动感模糊 / 毛玻璃；范围可选整张、只模糊涂抹处、涂抹处保持清晰、移轴。
 * 纯浏览器端像素计算，图片不会上传。预览用缩小图，下载时按原图尺寸重新计算，
 * 模糊强度、笔刷、羽化都按画面短边比例换算，所以预览和下载效果一致。
 */
(function () {
  const PREVIEW_SIDE = 1000;
  const MAX_SIDE = 8000;

  const TYPES = [
    ['gauss', '高斯模糊'],
    ['mosaic', '马赛克'],
    ['motion', '动感模糊'],
    ['frost', '毛玻璃']
  ];
  const RANGES = [
    ['all', '整张图片'],
    ['paint', '只模糊涂抹的地方'],
    ['keep', '涂抹的地方保持清晰'],
    ['tilt', '移轴（只留一条清晰带）']
  ];
  const DRAW_TOOLS = [
    ['brush', '🖌️ 画笔'],
    ['rect', '▭ 矩形'],
    ['ellipse', '◯ 椭圆'],
    ['erase', '🩹 橡皮擦']
  ];

  function newCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  // ---------- 盒式模糊（ch = 每像素通道数，4 = RGBA，1 = 蒙版） ----------
  function boxH(src, dst, w, h, r, ch) {
    if (r < 1) { dst.set(src); return; }
    const inv = 1 / (2 * r + 1), last = w - 1;
    for (let y = 0; y < h; y++) {
      const row = y * w * ch;
      for (let c = 0; c < ch; c++) {
        let sum = (r + 1) * src[row + c];
        for (let k = 1; k <= r; k++) sum += src[row + (k < last ? k : last) * ch + c];
        for (let x = 0; x < w; x++) {
          dst[row + x * ch + c] = sum * inv;
          const a = x + r + 1, b = x - r;
          sum += src[row + (a < last ? a : last) * ch + c] - src[row + (b > 0 ? b : 0) * ch + c];
        }
      }
    }
  }
  function boxV(src, dst, w, h, r, ch) {
    if (r < 1) { dst.set(src); return; }
    const inv = 1 / (2 * r + 1), last = h - 1, stride = w * ch;
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < ch; c++) {
        const col = x * ch + c;
        let sum = (r + 1) * src[col];
        for (let k = 1; k <= r; k++) sum += src[(k < last ? k : last) * stride + col];
        for (let y = 0; y < h; y++) {
          dst[y * stride + col] = sum * inv;
          const a = y + r + 1, b = y - r;
          sum += src[(a < last ? a : last) * stride + col] - src[(b > 0 ? b : 0) * stride + col];
        }
      }
    }
  }
  // 三次盒式模糊 ≈ 高斯模糊（结果写回 data）
  function gaussBlur(data, w, h, sigma, ch) {
    if (sigma < 0.3) return;
    const n = 3;
    const wIdeal = Math.sqrt(12 * sigma * sigma / n + 1);
    let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
    const wu = wl + 2;
    const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
    const tmp = new Uint8ClampedArray(data.length);
    for (let i = 0; i < n; i++) {
      const r = ((i < m ? wl : wu) - 1) / 2;
      boxH(data, tmp, w, h, r, ch);
      boxV(tmp, data, w, h, r, ch);
    }
  }

  // ---------- 透明图：先预乘透明度，避免透明处的颜色渗进来 ----------
  function hasAlpha(d) {
    for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return true;
    return false;
  }
  function premultiply(d) {
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3] / 255;
      d[i] *= a; d[i + 1] *= a; d[i + 2] *= a;
    }
  }
  function unpremultiply(d) {
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      if (a > 0 && a < 255) {
        const k = 255 / a;
        d[i] *= k; d[i + 1] *= k; d[i + 2] *= k;
      }
    }
  }

  // ---------- 马赛克 ----------
  function mosaic(d, w, h, block) {
    for (let by = 0; by < h; by += block) {
      const ey = Math.min(h, by + block);
      for (let bx = 0; bx < w; bx += block) {
        const ex = Math.min(w, bx + block);
        let r = 0, g = 0, b = 0, a = 0;
        for (let y = by; y < ey; y++) {
          for (let x = bx, i = (y * w + bx) * 4; x < ex; x++, i += 4) {
            r += d[i]; g += d[i + 1]; b += d[i + 2]; a += d[i + 3];
          }
        }
        const n = (ey - by) * (ex - bx);
        r /= n; g /= n; b /= n; a /= n;
        for (let y = by; y < ey; y++) {
          for (let x = bx, i = (y * w + bx) * 4; x < ex; x++, i += 4) {
            d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = a;
          }
        }
      }
    }
  }

  // ---------- 动感模糊：沿某个方向取平均（拆成两段，计算量约 2√长度） ----------
  function linePass(src, dst, w, h, offs) {
    const n = offs.length, acc = new Uint32Array(w * 4);
    const lastX = w - 1, lastY = h - 1;
    for (let y = 0; y < h; y++) {
      acc.fill(0);
      for (let k = 0; k < n; k++) {
        const dx = offs[k][0];
        let sy = y + offs[k][1];
        sy = sy < 0 ? 0 : sy > lastY ? lastY : sy;
        const row = sy * w;
        for (let x = 0, j = 0; x < w; x++, j += 4) {
          let sx = x + dx;
          sx = sx < 0 ? 0 : sx > lastX ? lastX : sx;
          const i = (row + sx) * 4;
          acc[j] += src[i]; acc[j + 1] += src[i + 1]; acc[j + 2] += src[i + 2]; acc[j + 3] += src[i + 3];
        }
      }
      const base = y * w * 4;
      for (let j = 0; j < acc.length; j++) dst[base + j] = acc[j] / n;
    }
  }
  function motionBlur(d, w, h, len, angleDeg) {
    if (len < 1.5) return;
    const a = angleDeg * Math.PI / 180, cx = Math.cos(a), cy = -Math.sin(a);
    const n1 = Math.max(1, Math.round(Math.sqrt(len)));
    const n2 = Math.max(1, Math.round(len / n1));
    const offsets = (count, step) => {
      const o = [];
      for (let i = 0; i < count; i++) {
        const t = (i - (count - 1) / 2) * step;
        o.push([Math.round(t * cx), Math.round(t * cy)]);
      }
      return o;
    };
    const tmp = new Uint8ClampedArray(d.length);
    linePass(d, tmp, w, h, offsets(n1, 1));
    linePass(tmp, d, w, h, offsets(n2, n1));
  }

  // ---------- 毛玻璃：每个像素随机取附近像素，再轻微柔化 ----------
  function frost(d, w, h, rad) {
    if (rad < 0.5) return;
    const src = d.slice();
    const R = Math.max(1, Math.round(rad)), span = 2 * R + 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // 固定哈希：拖动其他设置时颗粒位置不跳动
        let s = Math.imul(x, 374761393) + Math.imul(y, 668265263) | 0;
        s = Math.imul(s ^ (s >>> 13), 1274126177);
        s ^= s >>> 16;
        const u = s >>> 0;
        let sx = x + (u % span) - R, sy = y + ((u >>> 12) % span) - R;
        sx = sx < 0 ? 0 : sx >= w ? w - 1 : sx;
        sy = sy < 0 ? 0 : sy >= h ? h - 1 : sy;
        const i = (y * w + x) * 4, k = (sy * w + sx) * 4;
        d[i] = src[k]; d[i + 1] = src[k + 1]; d[i + 2] = src[k + 2]; d[i + 3] = src[k + 3];
      }
    }
    gaussBlur(d, w, h, Math.max(0.6, R * 0.12), 4);
  }

  // 按设置模糊整张图（返回新数组）。强度按短边比例换算。
  function blurAll(data, w, h, p) {
    const d = new Uint8ClampedArray(data);
    const S = Math.min(w, h), s = p.strength / 100;
    const alpha = hasAlpha(d);
    if (alpha) premultiply(d);
    if (p.type === 'gauss') gaussBlur(d, w, h, s * S * 0.04, 4);
    else if (p.type === 'mosaic') mosaic(d, w, h, Math.max(2, Math.round(S * (0.004 + s * 0.08))));
    else if (p.type === 'motion') motionBlur(d, w, h, s * S * 0.2, p.angle);
    else if (p.type === 'frost') frost(d, w, h, s * S * 0.05);
    if (alpha) unpremultiply(d);
    return d;
  }

  // ---------- 蒙版：255 = 模糊，0 = 保持清晰 ----------
  function paintMask(ops, w, h, feather) {
    const S = Math.min(w, h);
    const c = newCanvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    drawOps(ctx, ops, w, h, '#fff');
    const px = ctx.getImageData(0, 0, w, h).data;
    const m = new Uint8ClampedArray(w * h);
    for (let i = 0, j = 3; i < m.length; i++, j += 4) m[i] = px[j];
    gaussBlur(m, w, h, feather / 100 * S * 0.03, 1);
    return m;
  }
  function drawOps(ctx, ops, w, h, color) {
    const S = Math.min(w, h);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const op of ops) {
      ctx.globalCompositeOperation = op.tool === 'erase' ? 'destination-out' : 'source-over';
      ctx.fillStyle = ctx.strokeStyle = color;
      if (op.tool === 'brush' || op.tool === 'erase') {
        const lw = op.size * S, pts = op.pts;
        if (pts.length === 1) {
          ctx.beginPath();
          ctx.arc(pts[0][0] * w, pts[0][1] * h, lw / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.lineWidth = lw;
          ctx.beginPath();
          ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0] * w, pts[i][1] * h);
          ctx.stroke();
        }
      } else {
        const x = Math.min(op.x0, op.x1) * w, y = Math.min(op.y0, op.y1) * h;
        const rw = Math.abs(op.x1 - op.x0) * w, rh = Math.abs(op.y1 - op.y0) * h;
        ctx.beginPath();
        if (op.tool === 'rect') ctx.rect(x, y, rw, rh);
        else ctx.ellipse(x + rw / 2, y + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  }
  function tiltMask(w, h, t) {
    const m = new Uint8ClampedArray(w * h);
    const horiz = t.dir === 'h';
    const L = horiz ? h : w;
    const center = t.pos / 100 * L, half = t.band / 100 * L / 2, tr = Math.max(1, t.trans / 100 * L);
    const line = new Float32Array(L);
    for (let i = 0; i < L; i++) {
      const d = Math.abs(i + 0.5 - center) - half;
      const u = d <= 0 ? 0 : d >= tr ? 1 : d / tr;
      line[i] = 255 * u * u * (3 - 2 * u);
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) m[y * w + x] = horiz ? line[y] : line[x];
    }
    return m;
  }

  function compose(orig, blurred, mask, w, h) {
    const out = new Uint8ClampedArray(orig.length);
    if (!mask) { out.set(blurred); return out; }
    for (let i = 0, j = 0; j < mask.length; i += 4, j++) {
      const m = mask[j];
      if (m === 0) {
        out[i] = orig[i]; out[i + 1] = orig[i + 1]; out[i + 2] = orig[i + 2]; out[i + 3] = orig[i + 3];
      } else if (m === 255) {
        out[i] = blurred[i]; out[i + 1] = blurred[i + 1]; out[i + 2] = blurred[i + 2]; out[i + 3] = blurred[i + 3];
      } else {
        const k = m / 255;
        out[i] = orig[i] + (blurred[i] - orig[i]) * k;
        out[i + 1] = orig[i + 1] + (blurred[i + 1] - orig[i + 1]) * k;
        out[i + 2] = orig[i + 2] + (blurred[i + 2] - orig[i + 2]) * k;
        out[i + 3] = orig[i + 3] + (blurred[i + 3] - orig[i + 3]) * k;
      }
    }
    return out;
  }

  function buildMask(w, h, st) {
    if (st.range === 'all') return null;
    if (st.range === 'tilt') return tiltMask(w, h, st.tilt);
    const m = paintMask(st.ops, w, h, st.feather);
    if (st.range === 'keep') for (let i = 0; i < m.length; i++) m[i] = 255 - m[i];
    return m;
  }

  function sourceAt(img, W, H, side) {
    const s = Math.min(1, side / Math.max(W, H));
    const w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
    const canvas = newCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    return { w, h, data: ctx.getImageData(0, 0, w, h).data };
  }

  function render(container) {
    const seg = (id, items, active) => `
      <div class="blr-seg" id="${id}">
        ${items.map(([k, label]) => `<button type="button" data-k="${k}" class="${k === active ? 'active' : ''}">${label}</button>`).join('')}
      </div>`;
    const slider = (id, label, min, max, val) => `
      <label class="adj-row">
        <span class="adj-name">${label}</span>
        <input type="range" id="${id}" min="${min}" max="${max}" step="1" value="${val}">
        <span class="adj-val" id="${id}Val">${val}</span>
      </label>`;

    container.innerHTML = `
      <div class="crop-tool blr-tool">
        <label class="crop-drop" id="blrDrop">
          <input type="file" accept="image/*" id="blrFile" hidden>
          <div class="crop-drop-icon">🌫️</div>
          <div><strong>点击选择图片</strong>，或把图片拖到这里</div>
          <div class="crop-hint">也可以直接 Ctrl+V 粘贴截图 · 在你的浏览器里本地处理，图片不会上传</div>
        </label>

        <div class="crop-work" id="blrWork" hidden>
          <div class="crop-toolbar">
            <span class="crop-label" id="blrTip">整张图片模糊。想只模糊一部分（比如给人脸、车牌、聊天记录打码），在右边「模糊范围」里选「只模糊涂抹的地方」。</span>
            <button type="button" class="crop-btn blr-change" id="blrChange">换一张图片</button>
          </div>

          <div class="adj-main">
            <div class="crop-compare">
              <section class="crop-pane">
                <div class="crop-pane-head">
                  <strong>原图</strong>
                  <span class="crop-pane-meta" id="blrOrigInfo"></span>
                </div>
                <div class="crop-pane-body crop-checker">
                  <div class="blr-stage" id="blrStage">
                    <canvas id="blrOrig"></canvas>
                    <canvas id="blrOverlay" class="blr-overlay"></canvas>
                  </div>
                </div>
              </section>

              <section class="crop-pane">
                <div class="crop-pane-head">
                  <strong>模糊效果</strong>
                  <span class="crop-pane-meta" id="blrInfo"></span>
                </div>
                <div class="crop-pane-body crop-checker">
                  <canvas id="blrPreview"></canvas>
                </div>
                <div class="crop-actions">
                  <select id="blrFormat" aria-label="保存格式">
                    <option value="image/jpeg">JPG（体积小）</option>
                    <option value="image/png">PNG（无损，保留透明）</option>
                  </select>
                  <button type="button" class="crop-btn primary" id="blrDownload">下载结果</button>
                </div>
              </section>
            </div>

            <aside class="adj-panel blr-panel">
              <div class="adj-group">
                <div class="adj-group-title">模糊方式</div>
                ${seg('blrType', TYPES, 'gauss')}
                ${slider('blrStrength', '模糊强度', 1, 100, 40)}
                <div id="blrAngleRow">${slider('blrAngle', '方向角度', 0, 180, 0)}</div>
              </div>

              <div class="adj-group">
                <div class="adj-group-title">模糊范围</div>
                <div class="blr-seg blr-seg-col" id="blrRange">
                  ${RANGES.map(([k, label]) => `<button type="button" data-k="${k}" class="${k === 'all' ? 'active' : ''}">${label}</button>`).join('')}
                </div>
              </div>

              <div class="adj-group" id="blrPaintGroup" hidden>
                <div class="adj-group-title">涂抹工具（在左边原图上画）</div>
                <div class="crop-hint blr-pan-tip">滚轮可放大细涂；放大后按住空格（或鼠标中键）拖动画面，手机用双指</div>
                ${seg('blrDraw', DRAW_TOOLS, 'brush')}
                ${slider('blrSize', '笔刷大小', 1, 100, 20)}
                ${slider('blrFeather', '边缘柔和', 0, 100, 15)}
                <div class="blr-btns">
                  <button type="button" class="crop-btn" id="blrUndo" disabled title="Ctrl+Z">↶ 撤销</button>
                  <button type="button" class="crop-btn" id="blrRedo" disabled title="Ctrl+Y">↷ 重做</button>
                  <button type="button" class="crop-btn" id="blrClear" disabled>清除</button>
                </div>
                <label class="blr-check"><input type="checkbox" id="blrShowMask" checked> 在原图上显示涂抹标记</label>
              </div>

              <div class="adj-group" id="blrTiltGroup" hidden>
                <div class="adj-group-title">清晰带（在左边原图上拖动可移动）</div>
                ${seg('blrTiltDir', [['h', '横向'], ['v', '竖向']], 'h')}
                ${slider('blrTiltPos', '位置', 0, 100, 50)}
                ${slider('blrTiltBand', '清晰宽度', 0, 90, 25)}
                ${slider('blrTiltTrans', '过渡范围', 1, 60, 20)}
              </div>
            </aside>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('blrDrop'), fileInput = $('blrFile'), work = $('blrWork');
    const origCanvas = $('blrOrig'), overlay = $('blrOverlay'), preview = $('blrPreview');
    const formatSel = $('blrFormat'), downloadBtn = $('blrDownload');

    let img = null, W = 0, H = 0, fileName = 'image', objectUrl = null;
    let src = null;              // 预览尺寸的原图像素
    let blurCache = null, blurKey = '';
    const st = {
      type: 'gauss', strength: 40, angle: 0,
      range: 'all', tool: 'brush', size: 20, feather: 15,
      ops: [], redo: [],
      tilt: { dir: 'h', pos: 50, band: 25, trans: 20 }
    };
    let showMask = true;
    let drawing = null, hover = null, tiltDrag = null;
    let pending = false;
    let hi = null, hiBlur = null, hiKey = ''; // 放大查看时用的高清原图和模糊结果（用到时才生成）
    const HI_PIXELS = 8e6;   // 模糊计算较慢，高清预览最多 800 万像素

    // ---------- 放大查看 / 预览底色 ----------
    const origBody = $('blrStage').parentElement, outBody = preview.parentElement;
    // 左图上要涂抹 / 拖动清晰带时，单指和左键留给涂抹；按住空格或鼠标中键拖动画面
    const free = e => st.range === 'all' || !overlay.contains(e.target);
    const origView = CropView.pane({
      body: origBody, stage: $('blrStage'), pixelW: () => W, canPan: free, canDbl: free,
      onChange: () => { if (src) drawOverlay(); },
      onPinch: () => { drawing = tiltDrag = hover = null; }
    });
    const outView = CropView.pane({ body: outBody, content: preview, pixelW: () => W, onChange: () => sharp.request() });
    const blurKeyOf = () => `${st.type}|${st.strength}|${st.type === 'motion' ? st.angle : 0}`;
    const sharp = CropView.sharp({
      view: outView,
      needed: () => src && CropView.hiSide(W, H, HI_PIXELS) > PREVIEW_SIDE,
      render() {
        hi = hi || sourceAt(img, W, H, CropView.hiSide(W, H, HI_PIXELS));
        if (hiKey !== blurKeyOf()) { hiBlur = blurAll(hi.data, hi.w, hi.h, st); hiKey = blurKeyOf(); }
        const out = compose(hi.data, hiBlur, buildMask(hi.w, hi.h, st), hi.w, hi.h);
        preview.width = hi.w; preview.height = hi.h;
        preview.getContext('2d').putImageData(new ImageData(out, hi.w, hi.h), 0, 0);
      }
    });
    CropView.link(origView, outView);
    CropView.bgBar(container.querySelector('.adj-main'), () => [origBody, outBody]);

    function loadFile(file) {
      if (!file || !file.type.startsWith('image/')) { alert('请选择图片文件'); return; }
      fileName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
      formatSel.value = /png|webp|gif/.test(file.type) ? 'image/png' : 'image/jpeg';
      const el = new Image();
      el.onload = () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = el.src;
        img = el;
        W = el.naturalWidth; H = el.naturalHeight;
        drop.hidden = true; work.hidden = false;
        $('blrOrigInfo').textContent = `${W} × ${H} px`;
        src = sourceAt(img, W, H, PREVIEW_SIDE);
        hi = hiBlur = null; hiKey = '';
        CropView.drawOriginal(origCanvas, img, W, H);
        origView.fit(W, H); outView.fit(W, H);
        st.ops = []; st.redo = [];
        blurKey = '';
        syncButtons();
        update();
      };
      el.onerror = () => { URL.revokeObjectURL(el.src); alert('图片无法读取，请换一张试试'); };
      el.src = URL.createObjectURL(file);
    }

    function outSize() {
      const s = Math.min(1, MAX_SIDE / Math.max(W, H));
      return [Math.round(W * s), Math.round(H * s)];
    }

    function update() {
      if (pending || !src) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        const key = blurKeyOf();
        if (key !== blurKey) {
          blurCache = blurAll(src.data, src.w, src.h, st);
          blurKey = key;
        }
        const mask = buildMask(src.w, src.h, st);
        const out = compose(src.data, blurCache, mask, src.w, src.h);
        preview.width = src.w; preview.height = src.h;
        preview.getContext('2d').putImageData(new ImageData(out, src.w, src.h), 0, 0);
        sharp.invalidate();
        const [ow, oh] = outSize();
        const empty = (st.range === 'paint' || st.range === 'keep') && !st.ops.some(o => o.tool !== 'erase');
        $('blrInfo').textContent = empty
          ? (st.range === 'paint' ? '还没涂抹，先在左图上画出要模糊的地方' : '还没涂抹，整张都会模糊')
          : `${ow} × ${oh} px`;
        drawOverlay();
      });
    }

    // ---------- 左图上的涂抹标记 / 清晰带 / 笔刷光标 ----------
    function drawOverlay() {
      // 放大后标记层也跟着提高清晰度（最多 3 倍），笔刷圆圈才不会糊
      const k = Math.min(3, Math.max(1, origView.zoom));
      const ow = Math.round(src.w * k), oh = Math.round(src.h * k);
      if (overlay.width !== ow || overlay.height !== oh) { overlay.width = ow; overlay.height = oh; }
      const w = overlay.width, h = overlay.height;
      const ctx = overlay.getContext('2d');
      ctx.clearRect(0, 0, w, h);
      const S = Math.min(w, h);
      const scale = w / (overlay.getBoundingClientRect().width || w);
      if (st.range === 'paint' || st.range === 'keep') {
        if (showMask) {
          const ops = drawing ? st.ops.concat([drawing]) : st.ops;
          const tmp = newCanvas(w, h);
          const tctx = tmp.getContext('2d');
          drawOps(tctx, ops, w, h, '#fff');
          tctx.globalCompositeOperation = 'source-in';
          tctx.fillStyle = st.range === 'paint' ? 'rgba(239,68,68,.45)' : 'rgba(34,197,94,.45)';
          tctx.fillRect(0, 0, w, h);
          ctx.drawImage(tmp, 0, 0);
        }
        if (drawing && (drawing.tool === 'rect' || drawing.tool === 'ellipse')) {
          const x = Math.min(drawing.x0, drawing.x1) * w, y = Math.min(drawing.y0, drawing.y1) * h;
          const rw = Math.abs(drawing.x1 - drawing.x0) * w, rh = Math.abs(drawing.y1 - drawing.y0) * h;
          ctx.save();
          ctx.lineWidth = 1.5 * scale;
          ctx.setLineDash([5 * scale, 4 * scale]);
          ctx.strokeStyle = '#fff';
          ctx.beginPath();
          if (drawing.tool === 'rect') ctx.rect(x, y, rw, rh);
          else ctx.ellipse(x + rw / 2, y + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
        if (hover && (st.tool === 'brush' || st.tool === 'erase')) {
          const r = st.size / 400 * S / 2;
          ctx.save();
          ctx.lineWidth = 1.5 * scale;
          ctx.strokeStyle = '#fff';
          ctx.beginPath(); ctx.arc(hover[0] * w, hover[1] * h, r, 0, Math.PI * 2); ctx.stroke();
          ctx.strokeStyle = 'rgba(0,0,0,.6)';
          ctx.lineWidth = 1 * scale;
          ctx.beginPath(); ctx.arc(hover[0] * w, hover[1] * h, r + 1.5 * scale, 0, Math.PI * 2); ctx.stroke();
          ctx.restore();
        }
      } else if (st.range === 'tilt') {
        const t = st.tilt, horiz = t.dir === 'h';
        const L = horiz ? h : w;
        const c = t.pos / 100 * L, half = t.band / 100 * L / 2, tr = t.trans / 100 * L;
        const line = (v, dash) => {
          ctx.setLineDash(dash ? [6 * scale, 5 * scale] : []);
          ctx.beginPath();
          if (horiz) { ctx.moveTo(0, v); ctx.lineTo(w, v); } else { ctx.moveTo(v, 0); ctx.lineTo(v, h); }
          ctx.stroke();
        };
        ctx.save();
        ctx.lineWidth = 1.5 * scale;
        ctx.strokeStyle = 'rgba(255,255,255,.95)';
        ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 3;
        line(c - half, false); line(c + half, false);
        ctx.strokeStyle = 'rgba(255,255,255,.7)';
        line(c - half - tr, true); line(c + half + tr, true);
        ctx.restore();
      }
    }

    function posOf(e) {
      const r = overlay.getBoundingClientRect();
      return [
        Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
        Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
      ];
    }

    overlay.addEventListener('pointerdown', e => {
      if (!src || e.button > 0 || origView.isPinching()) return;
      const p = posOf(e);
      if (st.range === 'tilt') {
        tiltDrag = { start: p, pos: st.tilt.pos };
        overlay.setPointerCapture(e.pointerId);
        return;
      }
      if (st.range !== 'paint' && st.range !== 'keep') return;
      e.preventDefault();
      overlay.setPointerCapture(e.pointerId);
      if (st.tool === 'brush' || st.tool === 'erase') {
        drawing = { tool: st.tool, size: st.size / 400, pts: [p] };
      } else {
        drawing = { tool: st.tool, x0: p[0], y0: p[1], x1: p[0], y1: p[1] };
      }
      drawOverlay();
    });
    overlay.addEventListener('pointermove', e => {
      if (!src) return;
      const p = posOf(e);
      if (tiltDrag) {
        const horiz = st.tilt.dir === 'h';
        const delta = horiz ? p[1] - tiltDrag.start[1] : p[0] - tiltDrag.start[0];
        st.tilt.pos = Math.round(Math.min(100, Math.max(0, tiltDrag.pos + delta * 100)));
        syncTilt();
        update();
        return;
      }
      hover = e.pointerType === 'mouse' ? p : null;
      if (drawing) {
        if (drawing.pts) {
          const last = drawing.pts[drawing.pts.length - 1];
          if (Math.hypot((p[0] - last[0]) * overlay.width, (p[1] - last[1]) * overlay.height) > 1) drawing.pts.push(p);
        } else {
          drawing.x1 = p[0]; drawing.y1 = p[1];
        }
      }
      drawOverlay();
    });
    function endDraw() {
      tiltDrag = null;
      if (!drawing) return;
      const d = drawing;
      drawing = null;
      const tiny = !d.pts && (Math.abs(d.x1 - d.x0) * overlay.width < 3 || Math.abs(d.y1 - d.y0) * overlay.height < 3);
      if (!tiny) {
        st.ops.push(d);
        st.redo = [];
        syncButtons();
      }
      update();
    }
    overlay.addEventListener('pointerup', endDraw);
    overlay.addEventListener('pointercancel', endDraw);
    overlay.addEventListener('pointerleave', () => { hover = null; if (src && !drawing) drawOverlay(); });

    // ---------- 面板控件 ----------
    function bindSeg(id, fn) {
      const box = $(id);
      box.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b) return;
        box.querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
        fn(b.dataset.k);
      });
    }
    function bindSlider(id, fn) {
      const s = $(id), v = $(id + 'Val');
      s.addEventListener('input', () => { v.textContent = s.value; fn(+s.value); });
    }
    function setSlider(id, val) { $(id).value = val; $(id + 'Val').textContent = val; }
    function syncTilt() {
      setSlider('blrTiltPos', st.tilt.pos);
      setSlider('blrTiltBand', st.tilt.band);
      setSlider('blrTiltTrans', st.tilt.trans);
    }
    function syncButtons() {
      $('blrUndo').disabled = !st.ops.length;
      $('blrRedo').disabled = !st.redo.length;
      $('blrClear').disabled = !st.ops.length;
    }
    const TIPS = {
      all: '整张图片模糊。想只模糊一部分（比如给人脸、车牌、聊天记录打码），在右边「模糊范围」里选「只模糊涂抹的地方」。',
      paint: '在左边原图上用画笔/矩形/椭圆标出要模糊的地方（红色），右边会实时显示效果。',
      keep: '在左边原图上标出要保持清晰的主体（绿色），其余部分都会被模糊，适合做背景虚化。',
      tilt: '只保留一条清晰带，上下（或左右）逐渐模糊，做出「移轴微缩」效果。在左图上拖动可移动清晰带。'
    };
    function syncRange() {
      $('blrPaintGroup').hidden = !(st.range === 'paint' || st.range === 'keep');
      $('blrTiltGroup').hidden = st.range !== 'tilt';
      $('blrTip').textContent = TIPS[st.range];
      RANGES.forEach(([k]) => $('blrStage').classList.toggle('mode-' + k, k === st.range));
    }

    bindSeg('blrType', k => {
      st.type = k;
      $('blrAngleRow').hidden = k !== 'motion';
      update();
    });
    $('blrAngleRow').hidden = true;
    bindSlider('blrStrength', v => { st.strength = v; update(); });
    bindSlider('blrAngle', v => { st.angle = v; update(); });
    bindSeg('blrRange', k => { st.range = k; syncRange(); update(); });
    bindSeg('blrDraw', k => { st.tool = k; });
    bindSlider('blrSize', v => { st.size = v; drawOverlay(); });
    bindSlider('blrFeather', v => { st.feather = v; update(); });
    bindSeg('blrTiltDir', k => { st.tilt.dir = k; update(); });
    bindSlider('blrTiltPos', v => { st.tilt.pos = v; update(); });
    bindSlider('blrTiltBand', v => { st.tilt.band = v; update(); });
    bindSlider('blrTiltTrans', v => { st.tilt.trans = v; update(); });
    $('blrShowMask').addEventListener('change', e => { showMask = e.target.checked; drawOverlay(); });

    function undo() { if (st.ops.length) { st.redo.push(st.ops.pop()); syncButtons(); update(); } }
    function redo() { if (st.redo.length) { st.ops.push(st.redo.pop()); syncButtons(); update(); } }
    $('blrUndo').addEventListener('click', undo);
    $('blrRedo').addEventListener('click', redo);
    $('blrClear').addEventListener('click', () => {
      if (!st.ops.length) return;
      st.redo = st.ops.reverse(); st.ops = [];
      syncButtons(); update();
    });

    function onKey(e) {
      if (!container.isConnected) { document.removeEventListener('keydown', onKey); return; }
      if (work.hidden || !(e.ctrlKey || e.metaKey) || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
    }
    document.addEventListener('keydown', onKey);

    window.addEventListener('resize', () => { if (container.isConnected && src) drawOverlay(); });

    // ---------- 选图 ----------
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

    $('blrChange').addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });

    // ---------- 下载：按原图尺寸重新计算 ----------
    downloadBtn.addEventListener('click', () => {
      if (!img) return;
      const type = formatSel.value;
      downloadBtn.disabled = true;
      downloadBtn.textContent = '处理中…';
      setTimeout(() => {
        try {
          const full = sourceAt(img, W, H, MAX_SIDE);
          const blurred = blurAll(full.data, full.w, full.h, st);
          const mask = buildMask(full.w, full.h, st);
          const out = compose(full.data, blurred, mask, full.w, full.h);
          const canvas = newCanvas(full.w, full.h);
          const ctx = canvas.getContext('2d');
          if (type === 'image/jpeg') {
            const tmp = newCanvas(full.w, full.h);
            tmp.getContext('2d').putImageData(new ImageData(out, full.w, full.h), 0, 0);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, full.w, full.h);
            ctx.drawImage(tmp, 0, 0);
          } else {
            ctx.putImageData(new ImageData(out, full.w, full.h), 0, 0);
          }
          canvas.toBlob(blob => {
            downloadBtn.disabled = false;
            downloadBtn.textContent = '下载结果';
            if (!blob) { alert('导出失败，请换一种格式试试'); return; }
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${fileName}_blur.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          }, type, 0.93);
        } catch (err) {
          console.error(err);
          downloadBtn.disabled = false;
          downloadBtn.textContent = '下载结果';
          alert('图片太大，处理失败，请换一张小一点的图片试试');
        }
      }, 30);
    });
  }

  MODULES.find(m => m.id === 'image').tools.push({
    id: 'blur',
    name: '图片模糊',
    desc: '高斯模糊、马赛克、动感模糊、毛玻璃、移轴；可整张模糊，也可涂抹局部打码或虚化背景',
    render
  });
})();
