/**
 * 图片处理 → 图片加边框
 * 上传图片 → 选择加框的方向（上/下/左/右）、宽度（像素或按图片比例，可每边单独设置）、颜色
 * → 左边原图、右边实时预览 → 下载。
 * 默认边框加在图片外面（画布变大，不遮挡原图）；也可以选「盖在图片边缘」（尺寸不变）。
 * 纯浏览器端处理，图片不会上传到任何服务器。
 */
(function () {
  const FORMATS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  const PREVIEW_MAX = 1400;     // 预览画布最长边
  const MAX_SIDE = 16384;       // 浏览器画布单边上限
  const MAX_PIXELS = 120e6;     // 画布总像素上限
  const SIDES = [['t', '上'], ['b', '下'], ['l', '左'], ['r', '右']];
  const SWATCHES = [
    ['#ffffff', '白色'], ['#000000', '黑色'], ['#808080', '灰色'], ['#f5f0e6', '米色'],
    ['#e53935', '红色'], ['#fb8c00', '橙色'], ['#fdd835', '黄色'], ['#43a047', '绿色'],
    ['#1e88e5', '蓝色'], ['#8e24aa', '紫色'], ['#f48fb1', '粉色']
  ];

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
      <div class="crop-tool bdr-tool">
        <label class="crop-drop" id="bdrDrop">
          <input type="file" accept="image/*" id="bdrFile" hidden>
          <div class="crop-drop-icon">🖼️</div>
          <div><strong>点击选择图片</strong>，或把图片拖到这里</div>
          <div class="crop-hint">也可以直接 Ctrl+V 粘贴截图 · 图片只在你的浏览器里处理，不会上传</div>
        </label>

        <div id="bdrWork" hidden>
          <div class="bdr-panel">
            <div class="bdr-row">
              <span class="bdr-key">方向</span>
              <div class="bdr-sides" id="bdrSides">
                ${SIDES.map(([k, n]) => `<label class="bdr-chip"><input type="checkbox" data-side="${k}" checked><span>${n}</span></label>`).join('')}
              </div>
              <div class="crop-ratios" id="bdrPresets">
                <button type="button" data-p="tblr">四周</button>
                <button type="button" data-p="tb">只上下</button>
                <button type="button" data-p="lr">只左右</button>
                <button type="button" data-p="b">只下边</button>
              </div>
            </div>

            <div class="bdr-row">
              <span class="bdr-key">宽度</span>
              <div class="bdr-width" id="bdrUniform">
                <input type="range" id="bdrRange" min="0" max="200" value="40" aria-label="边框宽度">
                <input type="number" id="bdrNum" min="0" value="40" aria-label="边框宽度数值">
              </div>
              <select id="bdrUnit" aria-label="宽度单位">
                <option value="px">像素</option>
                <option value="pct">% （按图片短边）</option>
              </select>
              <label class="bdr-check"><input type="checkbox" id="bdrEach"> 每边单独设置</label>
              <div class="bdr-each" id="bdrEachBox" hidden>
                ${SIDES.map(([k, n]) => `<label>${n}<input type="number" min="0" data-w="${k}" value="40"></label>`).join('')}
              </div>
            </div>

            <div class="bdr-row">
              <span class="bdr-key">颜色</span>
              <div class="bdr-swatches" id="bdrSwatches">
                ${SWATCHES.map(([c, n]) => `<button type="button" class="bdr-sw" data-c="${c}" title="${n}" style="background:${c}"></button>`).join('')}
                <button type="button" class="bdr-sw bdr-sw-clear" data-c="transparent" title="透明（仅 PNG/WebP）"></button>
              </div>
              <label class="bdr-picker" title="自定义颜色"><input type="color" id="bdrColor" value="#ffffff"> 自定义</label>
              <input type="text" id="bdrHex" class="bdr-hex" value="#ffffff" maxlength="7" aria-label="颜色代码">
            </div>

            <div class="bdr-row">
              <span class="bdr-key">位置</span>
              <label class="bdr-check"><input type="radio" name="bdrPos" value="out" checked> 加在图片外面（图片变大，不挡内容）</label>
              <label class="bdr-check"><input type="radio" name="bdrPos" value="in"> 盖在图片边缘（尺寸不变）</label>
              <button type="button" class="crop-btn" id="bdrChange">换一张图片</button>
            </div>
          </div>

          <div class="crop-compare">
            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>原图</strong>
                <span class="crop-pane-meta" id="bdrOrigInfo"></span>
              </div>
              <div class="crop-pane-body crop-checker"><canvas id="bdrOrig"></canvas></div>
            </section>

            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>加边框后</strong>
                <span class="crop-pane-meta" id="bdrOutInfo"></span>
              </div>
              <div class="crop-pane-body crop-checker"><canvas id="bdrOut"></canvas></div>
              <div class="crop-hint bdr-warn" id="bdrWarn" hidden></div>
              <div class="crop-actions">
                <select id="bdrFormat" aria-label="保存格式">
                  <option value="image/png">PNG（无损）</option>
                  <option value="image/jpeg">JPG（体积小）</option>
                  <option value="image/webp">WebP</option>
                </select>
                <button type="button" class="crop-btn primary" id="bdrDownload">下载图片</button>
              </div>
            </section>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('bdrDrop'), fileInput = $('bdrFile'), work = $('bdrWork');
    const range = $('bdrRange'), num = $('bdrNum'), unitSel = $('bdrUnit'), each = $('bdrEach');
    const colorIn = $('bdrColor'), hexIn = $('bdrHex'), formatSel = $('bdrFormat');
    const origCanvas = $('bdrOrig'), outCanvas = $('bdrOut');
    const sideBoxes = [...container.querySelectorAll('[data-side]')];
    const eachInputs = [...container.querySelectorAll('[data-w]')];

    const img = new Image();
    let fileName = 'image', objectUrl = null, W = 0, H = 0;
    let color = '#ffffff';
    let raf = 0;

    // ---------- 放大查看 / 预览底色（加边框后尺寸不同，左右各自放大） ----------
    const origBody = origCanvas.parentElement, outBody = outCanvas.parentElement;
    let hiOut = false;            // 右边当前是否已经是高清预览
    const origView = CropView.pane({ body: origBody, content: origCanvas, pixelW: () => W });
    const outView = CropView.pane({
      body: outBody, content: outCanvas, pixelW: () => W ? layout().w : 0,
      onChange: z => { if (W && z > 1 && !hiOut) update(); }
    });
    CropView.bgBar(container.querySelector('.crop-compare'), () => [origBody, outBody]);

    // ---------- 载入图片 ----------
    function loadFile(file) {
      if (!file || !file.type.startsWith('image/')) { alert('请选择图片文件'); return; }
      fileName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(file);
      img.onload = () => {
        W = img.naturalWidth; H = img.naturalHeight;
        drop.hidden = true; work.hidden = false;
        formatSel.value = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
        if (formatSel.value === 'image/jpeg' && color === 'transparent') setColor('#ffffff');
        $('bdrOrigInfo').textContent = `${W} × ${H} 像素`;
        // 默认宽度 = 短边的 4%，滑块最大 = 短边的一半
        const short = Math.min(W, H);
        if (unitSel.value === 'px') {
          range.max = Math.max(50, Math.round(short / 2));
          setUniform(Math.max(4, Math.round(short * 0.04)));
        }
        CropView.drawOriginal(origCanvas, img, W, H);
        origView.fit(W, H);
        outView.reset();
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
    $('bdrChange').addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });

    // ---------- 方向 ----------
    sideBoxes.forEach(cb => cb.addEventListener('change', update));
    $('bdrPresets').addEventListener('click', e => {
      const p = e.target.closest('button')?.dataset.p;
      if (!p) return;
      sideBoxes.forEach(cb => { cb.checked = p.includes(cb.dataset.side); });
      update();
    });

    // ---------- 宽度 ----------
    const clampNum = v => Math.max(0, isFinite(v) ? v : 0);
    function setUniform(v) {
      v = clampNum(v);
      num.value = v;
      range.value = Math.min(+range.max, v);
      eachInputs.forEach(i => { i.value = v; });
    }
    range.addEventListener('input', () => { setUniform(+range.value); update(); });
    num.addEventListener('input', () => {
      const v = clampNum(parseFloat(num.value));
      range.value = Math.min(+range.max, v);
      eachInputs.forEach(i => { i.value = v; });
      update();
    });
    eachInputs.forEach(i => i.addEventListener('input', update));
    each.addEventListener('change', () => {
      $('bdrEachBox').hidden = !each.checked;
      $('bdrUniform').hidden = each.checked;
      if (!each.checked) setUniform(parseFloat(num.value));
      update();
    });
    unitSel.addEventListener('change', () => {
      // 切换单位时按当前图片换算，保持边框看起来不变
      const short = Math.min(W, H) || 1000;
      const toPct = unitSel.value === 'pct';
      range.max = toPct ? 50 : Math.max(50, Math.round(short / 2));
      range.step = toPct ? 0.5 : 1;
      num.step = toPct ? 0.5 : 1;
      eachInputs.forEach(i => { i.step = num.step; });
      const conv = v => toPct ? Math.round(v / short * 1000) / 10 : Math.round(v / 100 * short);
      const vals = eachInputs.map(i => conv(clampNum(parseFloat(i.value))));
      num.value = conv(clampNum(parseFloat(num.value)));
      range.value = Math.min(+range.max, +num.value);
      eachInputs.forEach((i, k) => { i.value = vals[k]; });
      update();
    });

    // 每边实际像素（未勾选的方向 = 0）
    function borders() {
      const short = Math.min(W, H);
      const toPx = v => {
        v = clampNum(parseFloat(v));
        return Math.round(unitSel.value === 'pct' ? v / 100 * short : v);
      };
      const out = {};
      SIDES.forEach(([k]) => {
        const on = sideBoxes.find(cb => cb.dataset.side === k).checked;
        const v = each.checked ? eachInputs.find(i => i.dataset.w === k).value : num.value;
        out[k] = on ? toPx(v) : 0;
      });
      return out;
    }

    // ---------- 颜色 ----------
    function setColor(c) {
      color = c;
      if (c !== 'transparent') { colorIn.value = c; hexIn.value = c; }
      else hexIn.value = '透明';
      container.querySelectorAll('.bdr-sw').forEach(b => b.classList.toggle('active', b.dataset.c === c));
      if (c === 'transparent' && formatSel.value === 'image/jpeg') formatSel.value = 'image/png';
      update();
    }
    $('bdrSwatches').addEventListener('click', e => {
      const c = e.target.closest('.bdr-sw')?.dataset.c;
      if (c) setColor(c);
    });
    colorIn.addEventListener('input', () => setColor(colorIn.value));
    hexIn.addEventListener('change', () => {
      let v = hexIn.value.trim();
      if (!v.startsWith('#')) v = '#' + v;
      if (/^#[0-9a-f]{3}$/i.test(v)) v = '#' + [...v.slice(1)].map(ch => ch + ch).join('');
      if (/^#[0-9a-f]{6}$/i.test(v)) setColor(v.toLowerCase());
      else hexIn.value = color === 'transparent' ? '透明' : color;
    });
    formatSel.addEventListener('change', () => {
      if (formatSel.value === 'image/jpeg' && color === 'transparent') setColor('#ffffff');
    });
    container.querySelectorAll('[name=bdrPos]').forEach(r => r.addEventListener('change', update));
    const inside = () => container.querySelector('[name=bdrPos]:checked').value === 'in';

    // ---------- 绘制 ----------
    // 输出尺寸（原图像素）
    function layout() {
      const b = borders();
      if (inside()) {
        // 盖在边缘：边框不超过图片本身
        b.l = Math.min(b.l, W); b.r = Math.min(b.r, W - b.l);
        b.t = Math.min(b.t, H); b.b = Math.min(b.b, H - b.t);
        return { b, w: W, h: H, x: 0, y: 0 };
      }
      return { b, w: W + b.l + b.r, h: H + b.t + b.b, x: b.l, y: b.t };
    }

    // 在画布 g 上按比例 s 画出结果（s = 输出像素 / 原图像素）
    function draw(g, L, s, cw, ch, bg) {
      g.clearRect(0, 0, cw, ch);
      g.imageSmoothingQuality = 'high';
      const fill = (x, y, w, h) => {
        if (w <= 0 || h <= 0) return;
        if (bg === 'transparent') g.clearRect(x, y, w, h);
        else { g.fillStyle = bg; g.fillRect(x, y, w, h); }
      };
      const ix = Math.round(L.x * s), iy = Math.round(L.y * s);
      const iw = Math.round((L.x + W) * s) - ix, ih = Math.round((L.y + H) * s) - iy;
      g.drawImage(img, ix, iy, iw, ih);
      // 只填边框区域（原图里的透明部分保持透明）
      let t, b, l, r;
      if (inside()) {
        t = Math.round(L.b.t * s); b = Math.round(L.b.b * s);
        l = Math.round(L.b.l * s); r = Math.round(L.b.r * s);
      } else {
        t = iy; b = ch - iy - ih; l = ix; r = cw - ix - iw;
      }
      fill(0, 0, cw, t);
      fill(0, ch - b, cw, b);
      fill(0, t, l, ch - t - b);
      fill(cw - r, t, r, ch - t - b);
    }

    // 太大时自动缩小（浏览器画布有上限）
    function exportScale(L) {
      return Math.min(1, MAX_SIDE / L.w, MAX_SIDE / L.h, Math.sqrt(MAX_PIXELS / (L.w * L.h)));
    }

    function update() {
      if (!W) return;
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; redraw(); });
    }

    function redraw() {
      const L = layout();
      hiOut = outView.zoom > 1; // 放大查看时用原图清晰度
      const s = Math.min(1, (hiOut ? CropView.hiSide(L.w, L.h) : PREVIEW_MAX) / Math.max(L.w, L.h));
      outCanvas.width = Math.max(1, Math.round(L.w * s));
      outCanvas.height = Math.max(1, Math.round(L.h * s));
      draw(outCanvas.getContext('2d'), L, s, outCanvas.width, outCanvas.height, color);
      outView.fit(L.w, L.h, true);
      const es = exportScale(L);
      const ow = Math.round(L.w * es), oh = Math.round(L.h * es);
      const sides = SIDES.filter(([k]) => L.b[k] > 0).map(([k, n]) => `${n} ${L.b[k]}`).join('，');
      $('bdrOutInfo').textContent = `${ow} × ${oh} 像素` + (sides ? `（${sides}）` : '（没有边框）');
      const warn = $('bdrWarn');
      warn.hidden = es >= 1;
      if (es < 1) warn.textContent = `图片太大（${L.w} × ${L.h}），浏览器画不下，下载时会等比例缩小到 ${ow} × ${oh}。`;
    }

    // ---------- 下载 ----------
    $('bdrDownload').addEventListener('click', () => {
      if (!W) return;
      const type = formatSel.value;
      const L = layout();
      const es = exportScale(L);
      const out = document.createElement('canvas');
      out.width = Math.round(L.w * es); out.height = Math.round(L.h * es);
      const g = out.getContext('2d');
      if (type === 'image/jpeg') { g.fillStyle = '#ffffff'; g.fillRect(0, 0, out.width, out.height); }
      // JPG 不支持透明：透明边框按白色导出
      const bg = type === 'image/jpeg' && color === 'transparent' ? '#ffffff' : color;
      if (type === 'image/jpeg') {
        // draw() 会先 clearRect，JPG 需要先画到临时画布再铺白底
        const tmp = document.createElement('canvas');
        tmp.width = out.width; tmp.height = out.height;
        draw(tmp.getContext('2d'), L, es, out.width, out.height, bg);
        g.drawImage(tmp, 0, 0);
      } else {
        draw(g, L, es, out.width, out.height, bg);
      }
      out.toBlob(b => {
        if (!b) { alert('导出失败，请换一种格式试试'); return; }
        saveBlob(b, `${fileName}_border.${FORMATS[type]}`);
      }, type, 0.92);
    });

    setColor('#ffffff');
  }

  MODULES.find(m => m.id === 'image').tools.push({
    id: 'border',
    name: '图片加边框',
    desc: '给图片加纯色边框，可选上下左右方向、宽度和颜色',
    render
  });
})();
