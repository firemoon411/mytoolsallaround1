/**
 * 图片处理 → 胶卷相机质感
 * 胶片色调预设 + 颗粒、暗角、光晕、褪色、漏光、日期戳、相框，纯浏览器端处理，图片不会上传。
 * 预览用缩小图实时计算，下载时按原图尺寸重新计算（颗粒、光晕等按画面比例缩放，效果一致）。
 */
(function () {
  const PREVIEW_SIDE = 1000;
  const THUMB_SIDE = 144;
  const MAX_SIDE = 8000;

  // 滑块：key, 名称, 最小, 最大
  const GROUPS = [
    { title: '基础', items: [
      ['intensity', '胶片强度', 0, 100],
      ['exposure', '曝光', -100, 100],
      ['contrast', '对比度', -100, 100],
      ['saturation', '饱和度', -100, 100],
      ['temperature', '色温', -100, 100],
      ['tint', '色调', -100, 100]
    ] },
    { title: '胶片质感', items: [
      ['fade', '褪色', 0, 100],
      ['rolloff', '高光柔和', 0, 100],
      ['halation', '高光光晕', 0, 100],
      ['vignette', '暗角', 0, 100],
      ['grain', '颗粒', 0, 100],
      ['grainSize', '颗粒大小', 0, 100]
    ] },
    { title: '漏光', items: [
      ['leak', '漏光强度', 0, 100]
    ] }
  ];
  const KEYS = GROUPS.flatMap(g => g.items.map(i => i[0]));
  const BASE = Object.fromEntries(KEYS.map(k => [k, 0]));
  BASE.intensity = 100;
  BASE.grainSize = 30;

  // style：预设自带的胶片色彩（阴影/高光偏色、黑白），不显示为滑块
  const NONE = { mono: false, sh: [0, 0, 0], hi: [0, 0, 0] };
  const PRESETS = [
    { name: '原图', p: {}, s: NONE },
    { name: '暖调人像', p: { contrast: 10, saturation: -8, temperature: 18, fade: 14, rolloff: 45, halation: 15, vignette: 15, grain: 22 },
      s: { mono: false, sh: [8, 2, -6], hi: [10, 4, -4] } },
    { name: '清新绿调', p: { exposure: 8, contrast: 5, saturation: -12, temperature: -6, tint: -12, fade: 18, rolloff: 35, vignette: 10, grain: 22 },
      s: { mono: false, sh: [-8, 6, 4], hi: [6, 6, -6] } },
    { name: '鲜艳反转片', p: { contrast: 35, saturation: 30, temperature: 4, rolloff: 20, vignette: 25, grain: 12, grainSize: 20 },
      s: { mono: false, sh: [-4, -2, 10], hi: [4, 2, -4] } },
    { name: '冷调蓝', p: { contrast: 15, saturation: -18, temperature: -28, fade: 12, rolloff: 30, vignette: 15, grain: 20 },
      s: { mono: false, sh: [-6, 0, 12], hi: [-2, 4, 6] } },
    { name: '电影青橙', p: { contrast: 22, saturation: 5, temperature: 6, fade: 8, rolloff: 40, halation: 35, vignette: 20, grain: 25 },
      s: { mono: false, sh: [-12, 4, 14], hi: [14, 4, -10] } },
    { name: '褪色复古', p: { contrast: -10, saturation: -35, temperature: 25, fade: 38, rolloff: 30, vignette: 30, grain: 38, grainSize: 45, leak: 30 },
      s: { mono: false, sh: [6, -2, 10], hi: [10, 6, -10] } },
    { name: '拍立得', p: { exposure: 6, contrast: -6, saturation: -15, temperature: 8, tint: 8, fade: 26, rolloff: 40, vignette: 20, grain: 15 },
      s: { mono: false, sh: [-6, 4, 8], hi: [8, 6, 0] }, frame: 'polaroid' },
    { name: '一次性相机', p: { exposure: 5, contrast: 25, saturation: 15, temperature: 10, fade: 6, halation: 20, vignette: 45, grain: 40, grainSize: 40, leak: 35 },
      s: { mono: false, sh: [0, 2, 6], hi: [8, 4, -6] }, date: true },
    { name: '经典黑白', p: { contrast: 20, fade: 6, rolloff: 25, vignette: 20, grain: 35 },
      s: { mono: true, sh: [0, 0, 0], hi: [3, 1, -3] } },
    { name: '高反差黑白', p: { contrast: 55, rolloff: 10, vignette: 30, grain: 50, grainSize: 55 },
      s: { mono: true, sh: [0, 0, 0], hi: [0, 0, 0] } }
  ];

  const clamp = v => v < 0 ? 0 : v > 255 ? 255 : v;

  // 固定种子的随机数，保证拖动其他滑块时颗粒、漏光位置不跳动
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function newCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  // ---------- 颗粒噪点（按画面短边比例决定颗粒尺寸） ----------
  const grainCache = new Map();
  function grainNoise(w, h, size, mono) {
    const key = `${w}x${h}|${size}|${mono}`;
    if (grainCache.has(key)) return grainCache.get(key);
    const cell = Math.max(1, (0.8 + size / 100 * 3.2) * Math.min(w, h) / 1000);
    const nw = Math.max(1, Math.ceil(w / cell)), nh = Math.max(1, Math.ceil(h / cell));
    const small = newCanvas(nw, nh);
    const sctx = small.getContext('2d');
    const img = sctx.createImageData(nw, nh);
    const r = rng(12345 + size);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      // 近似高斯分布
      const g = (r() + r() + r() - 1.5) * 1.15;
      if (mono) {
        d[i] = d[i + 1] = d[i + 2] = 128 + g * 127;
      } else {
        // 彩色胶片：主要是亮度颗粒，带一点彩色噪点
        const cr = (r() - 0.5) * 0.35, cb = (r() - 0.5) * 0.35;
        d[i] = 128 + (g + cr) * 127;
        d[i + 1] = 128 + g * 127;
        d[i + 2] = 128 + (g + cb) * 127;
      }
      d[i + 3] = 255;
    }
    sctx.putImageData(img, 0, 0);
    const big = newCanvas(w, h);
    const bctx = big.getContext('2d', { willReadFrequently: true });
    bctx.imageSmoothingEnabled = cell > 1.2;
    bctx.drawImage(small, 0, 0, w, h);
    const out = bctx.getImageData(0, 0, w, h).data;
    if (grainCache.size > 6) grainCache.clear();
    grainCache.set(key, out);
    return out;
  }

  // ---------- 高光光晕：亮部模糊后叠一层橙红色光 ----------
  function halationMap(data, w, h) {
    const ds = Math.max(1, Math.min(w, h) / 160);
    const sw = Math.max(1, Math.round(w / ds)), sh = Math.max(1, Math.round(h / ds));
    const tmp = newCanvas(w, h);
    tmp.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0);
    const small = newCanvas(sw, sh);
    const sctx = small.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(tmp, 0, 0, sw, sh);
    const px = sctx.getImageData(0, 0, sw, sh);
    const p = px.data;
    let m = new Float32Array(sw * sh);
    for (let i = 0, j = 0; j < m.length; i += 4, j++) {
      const L = (0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) / 255;
      m[j] = L > 0.7 ? (L - 0.7) / 0.3 : 0;
    }
    // 三次盒式模糊 ≈ 高斯模糊
    const rad = 3;
    let t = new Float32Array(m.length);
    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          let s = 0, n = 0;
          for (let k = -rad; k <= rad; k++) {
            const xx = x + k;
            if (xx >= 0 && xx < sw) { s += m[y * sw + xx]; n++; }
          }
          t[y * sw + x] = s / n;
        }
      }
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          let s = 0, n = 0;
          for (let k = -rad; k <= rad; k++) {
            const yy = y + k;
            if (yy >= 0 && yy < sh) { s += t[yy * sw + x]; n++; }
          }
          m[y * sw + x] = s / n;
        }
      }
    }
    for (let i = 0, j = 0; j < m.length; i += 4, j++) {
      const v = Math.min(255, m[j] * 255 * 1.6);
      p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = 255;
    }
    sctx.putImageData(px, 0, 0);
    const big = newCanvas(w, h);
    const bctx = big.getContext('2d', { willReadFrequently: true });
    bctx.imageSmoothingQuality = 'high';
    bctx.drawImage(small, 0, 0, w, h);
    return bctx.getImageData(0, 0, w, h).data;
  }

  // ---------- 逐像素：色彩 + 影调 ----------
  function colorize(src, dst, w, h, p, st) {
    const ev = Math.pow(2, p.exposure / 60);
    const t = p.temperature / 100, tn = p.tint / 100;
    const mr = ev * (1 + 0.18 * t + 0.08 * tn);
    const mg = ev * (1 - 0.16 * tn);
    const mb = ev * (1 - 0.18 * t + 0.08 * tn);

    // 胶片影调曲线：S 形对比 + 高光柔和肩部 + 褪色（黑位抬起）
    const c = p.contrast / 100, ro = p.rolloff / 100, fd = p.fade / 100;
    const lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      let x = i / 255;
      if (c >= 0) {
        const s = x * x * (3 - 2 * x);
        x = x + (s - x) * Math.min(1, c * 1.3);
        if (c > 0.77) x = 0.5 + (x - 0.5) * (1 + (c - 0.77));
      } else {
        x = 0.5 + (x - 0.5) * (1 + c * 0.55);
      }
      if (ro) {
        // 高光压缩：亮部慢慢变平，不会生硬地剪成纯白
        if (x > 0.55) {
          const u = (x - 0.55) / 0.45;
          x = 0.55 + 0.45 * (u - ro * 0.3 * u * u);
        }
      }
      x = fd * 0.22 + x * (1 - fd * 0.22 - fd * 0.06);
      lut[i] = clamp(x * 255);
    }

    const sat = p.saturation / 100;
    const mono = st.mono;
    const [sr, sg, sb] = st.sh, [hr, hg, hb] = st.hi;
    const split = sr || sg || sb || hr || hg || hb;
    const mix = p.intensity / 100;
    const vig = p.vignette / 100;
    const cx = w / 2, cy = h / 2, rmax = Math.sqrt(cx * cx + cy * cy) || 1;

    for (let y = 0, i = 0; y < h; y++) {
      const dy2 = (y + 0.5 - cy) * (y + 0.5 - cy);
      for (let x = 0; x < w; x++, i += 4) {
        const r0 = src[i], g0 = src[i + 1], b0 = src[i + 2];
        let r = lut[clamp(r0 * mr) | 0];
        let g = lut[clamp(g0 * mg) | 0];
        let b = lut[clamp(b0 * mb) | 0];

        let L = 0.299 * r + 0.587 * g + 0.114 * b;
        if (mono) {
          r = g = b = L;
        } else {
          // 胶片饱和度：暗部和亮部的颜色自然变淡一点
          const ln = L / 255;
          let f = 1 + sat - 0.25 * (Math.abs(2 * ln - 1) ** 3);
          if (f < 0) f = 0;
          r = L + (r - L) * f; g = L + (g - L) * f; b = L + (b - L) * f;
        }

        if (split) {
          const ln = L / 255;
          const ws = (1 - ln) * (1 - ln), wh = ln * ln;
          r += sr * ws + hr * wh;
          g += sg * ws + hg * wh;
          b += sb * ws + hb * wh;
        }

        if (vig) {
          const dx = x + 0.5 - cx;
          let wv = Math.sqrt(dx * dx + dy2) / rmax;
          wv = wv > 0.25 ? Math.pow((wv - 0.25) / 0.75, 1.8) : 0;
          const m = 1 - vig * 0.8 * wv;
          r *= m; g *= m; b *= m;
        }

        if (mix < 1) {
          r = r0 + (r - r0) * mix; g = g0 + (g - g0) * mix; b = b0 + (b - b0) * mix;
        }
        dst[i] = r; dst[i + 1] = g; dst[i + 2] = b; dst[i + 3] = src[i + 3];
      }
    }

    // 光晕
    if (p.halation > 0 && mix > 0) {
      const hm = halationMap(dst, w, h);
      const a = p.halation / 100 * mix;
      for (let i = 0; i < dst.length; i += 4) {
        const v = hm[i] / 255 * a;
        if (!v) continue;
        if (mono) {
          dst[i] += v * 70; dst[i + 1] += v * 70; dst[i + 2] += v * 70;
        } else {
          dst[i] += v * 150; dst[i + 1] += v * 55; dst[i + 2] += v * 20;
        }
      }
    }

    // 颗粒：中间调最明显，纯黑纯白处较弱
    if (p.grain > 0 && mix > 0) {
      const n = grainNoise(w, h, p.grainSize, mono);
      const amt = p.grain / 100 * 46 * mix;
      for (let i = 0; i < dst.length; i += 4) {
        const ln = (0.299 * dst[i] + 0.587 * dst[i + 1] + 0.114 * dst[i + 2]) / 255;
        const k = amt * (1 - 0.65 * Math.pow(Math.abs(2 * ln - 1), 2)) / 128;
        dst[i] += (n[i] - 128) * k;
        dst[i + 1] += (n[i + 1] - 128) * k;
        dst[i + 2] += (n[i + 2] - 128) * k;
      }
    }
  }

  // ---------- 漏光：边缘几团橙红色光，"滤色"叠加 ----------
  function drawLeak(ctx, w, h, amount, pos, seed) {
    if (amount <= 0) return;
    const r = rng(seed * 7919 + 17);
    const S = Math.max(w, h);
    let side = pos;
    if (side === 'random') side = ['left', 'right', 'top', 'bottom', 'corner'][Math.floor(r() * 5)];
    const spots = [];
    const n = 2 + Math.floor(r() * 2);
    for (let k = 0; k < n; k++) {
      const along = 0.15 + r() * 0.7;
      let x, y;
      if (side === 'left') { x = -0.05 * w + r() * 0.08 * w; y = along * h; }
      else if (side === 'right') { x = 1.05 * w - r() * 0.08 * w; y = along * h; }
      else if (side === 'top') { x = along * w; y = -0.05 * h + r() * 0.08 * h; }
      else if (side === 'bottom') { x = along * w; y = 1.05 * h - r() * 0.08 * h; }
      else { x = (r() * 0.25) * w; y = (r() * 0.25) * h; }
      spots.push({ x, y, rad: S * (0.22 + r() * 0.25) });
    }
    const colors = [[255, 70, 20], [255, 140, 30], [255, 40, 70], [255, 190, 80]];
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    spots.forEach((s, k) => {
      const col = colors[(k + Math.floor(r() * 4)) % colors.length];
      const a = Math.min(1, amount / 100 * (0.75 + r() * 0.35));
      const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.rad);
      g.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},${a})`);
      g.addColorStop(0.45, `rgba(${col[0]},${col[1]},${col[2]},${a * 0.45})`);
      g.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    });
    ctx.restore();
  }

  // ---------- 日期戳：经典相机那种橙色数字 ----------
  function dateString(d, fmt) {
    if (!d) return '';
    const [Y, M, D] = d.split('-');
    if (!Y) return '';
    if (fmt === 'full') return `${Y} ${M} ${D}`;
    if (fmt === 'dot') return `${Y}.${M}.${D}`;
    return `'${Y.slice(2)} ${M} ${D}`;
  }
  const DATE_COLORS = { orange: '#ff8c1a', red: '#ff4a2a', yellow: '#ffd23a' };

  function drawDate(ctx, w, h, opt) {
    const text = dateString(opt.date, opt.dateFmt);
    if (!text) return;
    const short = Math.min(w, h);
    const fs = Math.max(8, Math.round(short * 0.045));
    const margin = short * 0.05;
    ctx.save();
    ctx.font = `bold ${fs}px "Courier New", Consolas, monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    const col = DATE_COLORS[opt.dateColor] || DATE_COLORS.orange;
    ctx.fillStyle = col;
    ctx.shadowColor = col;
    // 先画一层柔光（像数字曝光在胶片上的晕），再画清楚的数字
    ctx.shadowBlur = fs * 0.6;
    ctx.globalAlpha = 0.55;
    ctx.fillText(text, w - margin, h - margin);
    ctx.shadowBlur = fs * 0.12;
    ctx.globalAlpha = 0.92;
    ctx.fillText(text, w - margin, h - margin);
    ctx.restore();
  }

  // ---------- 相框 ----------
  function frameSizes(w, h, frame) {
    const s = Math.min(w, h);
    if (frame === 'white') { const b = Math.round(s * 0.035); return [b, b, b, b]; }
    if (frame === 'polaroid') { const b = Math.round(s * 0.06); return [b, b, Math.round(s * 0.24), b]; } // 上 右 下 左
    if (frame === 'black') { const b = Math.round(s * 0.03); return [b, b, b, b]; }
    return [0, 0, 0, 0];
  }

  /** 完整处理：输入 ImageData，返回结果 canvas */
  function process(srcData, w, h, p, st, opt) {
    const out = new ImageData(w, h);
    colorize(srcData.data, out.data, w, h, p, st);
    const photo = newCanvas(w, h);
    const pctx = photo.getContext('2d');
    pctx.putImageData(out, 0, 0);
    drawLeak(pctx, w, h, p.leak * p.intensity / 100, opt.leakPos, opt.leakSeed);
    if (opt.dateOn) drawDate(pctx, w, h, opt);

    const [ft, fr, fb, fl] = frameSizes(w, h, opt.frame);
    if (!ft) return photo;
    const c = newCanvas(w + fl + fr, h + ft + fb);
    const ctx = c.getContext('2d');
    ctx.fillStyle = opt.frame === 'black' ? '#111111' : '#f6f4ee';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(photo, fl, ft);
    if (opt.frame === 'black') {
      ctx.strokeStyle = 'rgba(255,255,255,.08)';
      ctx.lineWidth = 1;
      ctx.strokeRect(fl - 0.5, ft - 0.5, w + 1, h + 1);
    }
    return c;
  }

  function sourceAt(img, W, H, side) {
    const s = Math.min(1, side / Math.max(W, H));
    const w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
    const canvas = newCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    return { w, h, data: ctx.getImageData(0, 0, w, h) };
  }

  function toDateValue(d) {
    const z = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  }

  function render(container) {
    container.innerHTML = `
      <div class="crop-tool film-tool">
        <label class="crop-drop" id="filmDrop">
          <input type="file" accept="image/*" id="filmFile" hidden>
          <div class="crop-drop-icon">🎞️</div>
          <div><strong>点击选择图片</strong>，或把图片拖到这里</div>
          <div class="crop-hint">也可以直接 Ctrl+V 粘贴截图 · 在你的浏览器里本地处理，图片不会上传</div>
        </label>

        <div class="crop-work" id="filmWork" hidden>
          <div class="crop-toolbar">
            <span class="crop-label">胶片风格</span>
            <button type="button" class="crop-btn film-change" id="filmChange">换一张图片</button>
          </div>
          <div class="adj-presets film-presets" id="filmPresets">
            ${PRESETS.map((pr, i) => `
              <button type="button" data-i="${i}" class="${i === 0 ? 'active' : ''}">
                <canvas></canvas><span>${pr.name}</span>
              </button>`).join('')}
          </div>

          <div class="adj-main">
            <div class="crop-compare">
              <section class="crop-pane">
                <div class="crop-pane-head">
                  <strong>原图</strong>
                  <span class="crop-pane-meta" id="filmOrigInfo"></span>
                </div>
                <div class="crop-pane-body crop-checker">
                  <canvas id="filmOrig"></canvas>
                </div>
              </section>

              <section class="crop-pane">
                <div class="crop-pane-head">
                  <strong>胶片效果</strong>
                  <span class="crop-pane-meta" id="filmInfo"></span>
                </div>
                <div class="crop-pane-body crop-checker">
                  <canvas id="filmPreview"></canvas>
                </div>
                <div class="crop-actions">
                  <select id="filmFormat" aria-label="保存格式">
                    <option value="image/jpeg">JPG（体积小）</option>
                    <option value="image/png">PNG（无损）</option>
                  </select>
                  <button type="button" class="crop-btn primary" id="filmDownload">下载结果</button>
                </div>
              </section>
            </div>

            <aside class="adj-panel film-panel">
              <div class="adj-panel-head">
                <strong>调整</strong>
                <button type="button" class="crop-btn" id="filmReset">重置为当前风格</button>
              </div>
              ${GROUPS.map(g => `
                <div class="adj-group">
                  <div class="adj-group-title">${g.title}</div>
                  ${g.items.map(([key, label, min, max]) => `
                    <label class="adj-row">
                      <span class="adj-name">${label}</span>
                      <input type="range" min="${min}" max="${max}" step="1" value="0" data-key="${key}">
                      <span class="adj-val" data-val="${key}">0</span>
                    </label>`).join('')}
                  ${g.title === '漏光' ? `
                    <div class="film-row">
                      <span class="adj-name">位置</span>
                      <select id="filmLeakPos">
                        <option value="random">随机</option>
                        <option value="left">左侧</option>
                        <option value="right">右侧</option>
                        <option value="top">上方</option>
                        <option value="bottom">下方</option>
                        <option value="corner">左上角</option>
                      </select>
                      <button type="button" class="crop-btn film-small" id="filmLeakNext">换一种</button>
                    </div>` : ''}
                </div>`).join('')}

              <div class="adj-group">
                <div class="adj-group-title">日期戳</div>
                <label class="film-row film-check">
                  <input type="checkbox" id="filmDateOn"> 在右下角加上日期
                </label>
                <div class="film-row">
                  <span class="adj-name">日期</span>
                  <input type="date" id="filmDate">
                </div>
                <div class="film-row">
                  <span class="adj-name">样式</span>
                  <select id="filmDateFmt">
                    <option value="short">'24 12 13</option>
                    <option value="full">2024 12 13</option>
                    <option value="dot">2024.12.13</option>
                  </select>
                  <select id="filmDateColor">
                    <option value="orange">橙色</option>
                    <option value="red">红色</option>
                    <option value="yellow">黄色</option>
                  </select>
                </div>
              </div>

              <div class="adj-group">
                <div class="adj-group-title">相框</div>
                <div class="film-frames" id="filmFrames">
                  <button type="button" data-f="none" class="active">无</button>
                  <button type="button" data-f="white">白边</button>
                  <button type="button" data-f="polaroid">拍立得</button>
                  <button type="button" data-f="black">黑边</button>
                </div>
              </div>
              <div class="crop-hint">提示：双击滑块可恢复到当前风格的数值</div>
            </aside>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('filmDrop'), fileInput = $('filmFile'), work = $('filmWork');
    const origCanvas = $('filmOrig'), preview = $('filmPreview');
    const formatSel = $('filmFormat'), downloadBtn = $('filmDownload');
    const sliders = [...container.querySelectorAll('input[type=range]')];
    const presetBtns = [...container.querySelectorAll('#filmPresets button')];
    const frameBtns = [...container.querySelectorAll('#filmFrames button')];

    let img = null, W = 0, H = 0, fileName = 'image', objectUrl = null;
    let src = null;
    let presetIdx = 0;
    let params = { ...BASE };
    let style = NONE;
    const opt = { leakPos: 'random', leakSeed: 1, dateOn: false, date: toDateValue(new Date()),
      dateFmt: 'short', dateColor: 'orange', frame: 'none' };
    let pending = false;
    let hi = null;           // 放大查看时用的高清原图像素（用到时才生成）

    // ---------- 放大查看 / 预览底色 ----------
    const origBody = origCanvas.parentElement, outBody = preview.parentElement;
    const origView = CropView.pane({ body: origBody, content: origCanvas, pixelW: () => W });
    const outView = CropView.pane({ body: outBody, content: preview, pixelW: () => src ? framedSize()[0] : 0, onChange: () => sharp.request() });
    const sharp = CropView.sharp({
      view: outView,
      needed: () => src && CropView.hiSide(W, H) > PREVIEW_SIDE,
      render() {
        hi = hi || sourceAt(img, W, H, CropView.hiSide(W, H));
        const res = process(hi.data, hi.w, hi.h, params, style, opt);
        preview.width = res.width; preview.height = res.height;
        preview.getContext('2d').drawImage(res, 0, 0);
      }
    });
    // 加了相框后左右画面大小不同，就各看各的
    CropView.link(origView, outView, () => opt.frame === 'none');
    CropView.bgBar(container.querySelector('.adj-main'), () => [origBody, outBody]);
    // 原图尺寸加上相框后的大小
    function framedSize() {
      const f = frameSizes(W, H, opt.frame);
      return [W + f[1] + f[3], H + f[0] + f[2]];
    }

    $('filmDate').value = opt.date;

    function loadFile(file) {
      if (!file || !file.type.startsWith('image/')) { alert('请选择图片文件'); return; }
      fileName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
      // 日期默认用文件的修改日期（通常接近拍摄日期）
      if (file.lastModified) {
        opt.date = toDateValue(new Date(file.lastModified));
        $('filmDate').value = opt.date;
      }
      const el = new Image();
      el.onload = () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = el.src;
        img = el;
        W = el.naturalWidth; H = el.naturalHeight;
        drop.hidden = true; work.hidden = false;
        $('filmOrigInfo').textContent = `${W} × ${H} px`;
        src = sourceAt(img, W, H, PREVIEW_SIDE);
        hi = null;
        CropView.drawOriginal(origCanvas, img, W, H);
        origView.fit(W, H); outView.fit(...framedSize());
        drawThumbs();
        update();
      };
      el.onerror = () => { URL.revokeObjectURL(el.src); alert('图片无法读取，请换一张试试'); };
      el.src = URL.createObjectURL(file);
    }

    function drawThumbs() {
      const t = sourceAt(img, W, H, THUMB_SIDE);
      presetBtns.forEach((btn, i) => {
        const pr = PRESETS[i];
        // 缩略图很小，颗粒按原强度会显得太粗，减弱一些
        const tp = { ...BASE, ...pr.p };
        tp.grain *= 0.4;
        const res = process(t.data, t.w, t.h, tp, pr.s,
          { ...opt, dateOn: false, frame: 'none', leakSeed: 3 });
        const c = btn.querySelector('canvas');
        c.width = res.width; c.height = res.height;
        c.getContext('2d').drawImage(res, 0, 0);
      });
    }

    function outSize() {
      const s = Math.min(1, MAX_SIDE / Math.max(W, H));
      const w = Math.round(W * s), h = Math.round(H * s);
      const f = frameSizes(w, h, opt.frame);
      return [w + f[1] + f[3], h + f[0] + f[2]];
    }

    function update() {
      if (pending || !src) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        const res = process(src.data, src.w, src.h, params, style, opt);
        preview.width = res.width; preview.height = res.height;
        preview.getContext('2d').drawImage(res, 0, 0);
        outView.fit(...framedSize(), true);
        sharp.invalidate();
        const [ow, oh] = outSize();
        $('filmInfo').textContent = `${ow} × ${oh} px`;
      });
    }

    function setVal(s) {
      const v = +s.value;
      container.querySelector(`[data-val="${s.dataset.key}"]`).textContent = v;
    }
    function syncSliders() {
      sliders.forEach(s => { s.value = params[s.dataset.key]; setVal(s); });
    }
    function syncFrame() {
      frameBtns.forEach(b => b.classList.toggle('active', b.dataset.f === opt.frame));
    }

    function applyPreset(i) {
      const pr = PRESETS[i];
      presetIdx = i;
      params = { ...BASE, ...pr.p };
      style = pr.s;
      opt.frame = pr.frame || 'none';
      opt.dateOn = !!pr.date;
      $('filmDateOn').checked = opt.dateOn;
      presetBtns.forEach((b, k) => b.classList.toggle('active', k === i));
      syncSliders();
      syncFrame();
      update();
    }

    sliders.forEach(s => {
      s.addEventListener('input', () => {
        params[s.dataset.key] = +s.value;
        setVal(s);
        update();
      });
      s.addEventListener('dblclick', () => {
        const pv = { ...BASE, ...PRESETS[presetIdx].p };
        s.value = pv[s.dataset.key];
        s.dispatchEvent(new Event('input'));
      });
    });

    $('filmPresets').addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (btn) applyPreset(+btn.dataset.i);
    });
    $('filmReset').addEventListener('click', () => applyPreset(presetIdx));

    $('filmLeakPos').addEventListener('change', e => {
      opt.leakPos = e.target.value;
      if (params.leak === 0) { params.leak = 40; syncSliders(); }
      update();
    });
    $('filmLeakNext').addEventListener('click', () => {
      opt.leakSeed++;
      if (params.leak === 0) { params.leak = 40; syncSliders(); }
      update();
    });

    $('filmDateOn').addEventListener('change', e => { opt.dateOn = e.target.checked; update(); });
    $('filmDate').addEventListener('input', e => {
      opt.date = e.target.value;
      if (opt.date) { opt.dateOn = true; $('filmDateOn').checked = true; }
      update();
    });
    $('filmDateFmt').addEventListener('change', e => { opt.dateFmt = e.target.value; update(); });
    $('filmDateColor').addEventListener('change', e => { opt.dateColor = e.target.value; update(); });

    $('filmFrames').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      opt.frame = b.dataset.f;
      syncFrame();
      update();
    });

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

    $('filmChange').addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });

    downloadBtn.addEventListener('click', () => {
      if (!img) return;
      const type = formatSel.value;
      downloadBtn.disabled = true;
      downloadBtn.textContent = '处理中…';
      setTimeout(() => {
        try {
          const full = sourceAt(img, W, H, MAX_SIDE);
          const res = process(full.data, full.w, full.h, params, style, opt);
          let canvas = res;
          if (type === 'image/jpeg') {
            canvas = newCanvas(res.width, res.height);
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, res.width, res.height);
            ctx.drawImage(res, 0, 0);
          }
          canvas.toBlob(blob => {
            downloadBtn.disabled = false;
            downloadBtn.textContent = '下载结果';
            if (!blob) { alert('导出失败，请换一种格式试试'); return; }
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${fileName}_film.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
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
    id: 'film',
    name: '胶卷相机质感',
    desc: '模拟胶片相机的色调、颗粒、暗角、漏光和日期戳，一键出胶片感照片',
    render
  });
})();
