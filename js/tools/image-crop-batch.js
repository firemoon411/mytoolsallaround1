/**
 * 图片处理 → 图片裁剪 →「批量去边」
 * 一次选多张图片，逐张自动识别并去掉四周的纯色边 / 透明边，
 * 左右对比预览，可单张下载或打包 ZIP 下载。
 * 识别算法与单张模式相同（window.cropDetectBorder，定义在 image-crop.js）。
 * 纯浏览器端处理，图片不会上传到任何服务器。ZIP 用本站 vendor/jszip/jszip.min.js。
 */
(function () {
  const FORMATS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  const THUMB = 480;          // 卡片缩略图最长边
  const BIG = 1400;           // 放大预览最长边（先用缩略图顶上时）
  const FULL = 8192;          // 放大预览清晰版最长边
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

  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const nextFrame = () => new Promise(r => setTimeout(r, 0));

  function render(container) {
    container.innerHTML = `
      <div class="crop-tool cbt">
        <label class="crop-drop" id="cbtDrop">
          <input type="file" accept="image/*" id="cbtFile" multiple hidden>
          <div class="crop-drop-icon">🗂️</div>
          <div><strong>点击选择多张图片</strong>，或把一批图片拖到这里</div>
          <div class="crop-hint">每张图片会自动识别并去掉四周的白边、黑边等纯色边或透明边 · 图片只在你的浏览器里处理，不会上传</div>
        </label>

        <div id="cbtWork" hidden>
          <div class="crop-toolbar">
            <span class="crop-label">识别</span>
            <label class="crop-tol">灵敏度
              <input type="range" id="cbtTol" min="0" max="100" value="20">
              <span id="cbtTolVal">20</span>
            </label>
            <label class="crop-check">再多去
              <input type="number" id="cbtExtra" min="0" step="1" value="0" class="cbt-num"> px
            </label>
            <span class="crop-auto-msg">灵敏度越高，越接近边框颜色的部分也会被去掉；「再多去」可把残留的细线一起去掉</span>
          </div>

          <div class="crop-toolbar">
            <span class="crop-label">图片</span>
            <button type="button" class="crop-btn" id="cbtAdd">＋ 添加图片</button>
            <button type="button" class="crop-btn" id="cbtClear">全部清空</button>
            <span class="crop-label">保存格式</span>
            <select id="cbtFormat" class="cbt-select" aria-label="保存格式">
              <option value="image/png">PNG（无损）</option>
              <option value="same">和原图相同</option>
              <option value="image/jpeg">JPG（体积小）</option>
              <option value="image/webp">WebP</option>
            </select>
            <button type="button" class="crop-btn primary" id="cbtZip">打包下载全部（ZIP）</button>
          </div>

          <div class="crop-toolbar">
            <span class="crop-label">背景</span>
            <div id="cbtBgs"></div>
            <span class="crop-auto-msg">换底色更容易看清去边后的边缘，只影响预览</span>
          </div>

          <div class="cbt-status" id="cbtStatus"></div>
          <div class="cbt-list" id="cbtList"></div>
        </div>

        <div class="cbt-lb" id="cbtLb" hidden>
          <div class="cbt-lb-box">
            <div class="cbt-lb-head">
              <strong id="cbtLbTitle"></strong>
              <span class="crop-pane-meta" id="cbtLbMeta"></span>
              <button type="button" class="cbt-lb-close" id="cbtLbClose" aria-label="关闭">×</button>
            </div>
            <div class="cbt-lb-body">
              <button type="button" class="cbt-lb-nav" id="cbtLbPrev" aria-label="上一张">‹</button>
              <div class="cbt-lb-pair">
                <figure><figcaption>原图 <span class="cbt-lb-zoom" id="cbtLbZoomO"></span></figcaption><div class="cbt-lb-img" id="cbtLbOrigView"><div class="crop-res-stage" id="cbtLbOrigStage"><canvas id="cbtLbOrig"></canvas></div></div></figure>
                <figure><figcaption>去边后 <span class="cbt-lb-zoom" id="cbtLbZoomR"></span></figcaption><div class="cbt-lb-img crop-checker" id="cbtLbResView"><div class="crop-res-stage" id="cbtLbResStage"><canvas id="cbtLbRes"></canvas></div></div></figure>
              </div>
              <button type="button" class="cbt-lb-nav" id="cbtLbNext" aria-label="下一张">›</button>
            </div>
            <div class="cbt-lb-foot">
              <span class="crop-hint" id="cbtLbPos"></span>
              <span class="crop-hint">滚轮或双指捏合放大，按住拖动查看，双击放大 / 还原</span>
              <button type="button" class="crop-btn primary" id="cbtLbDl">下载这一张</button>
            </div>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('cbtDrop'), fileInput = $('cbtFile'), work = $('cbtWork');
    const list = $('cbtList'), statusEl = $('cbtStatus'), tolInput = $('cbtTol');
    const extraInput = $('cbtExtra'), formatSel = $('cbtFormat'), zipBtn = $('cbtZip');
    const lb = $('cbtLb');

    // 放大对比里的缩放 + 预览背景
    const bg = window.CropView.bgPicker($('cbtBgs'),
      () => [...list.querySelectorAll('.cbt-thumb[data-res]'), $('cbtLbResView'), $('cbtLbOrigView')]);
    const lbItem = () => items[lbIndex];
    const lbViews = [
      window.CropView.zoomable({ viewport: $('cbtLbOrigView'), stage: $('cbtLbOrigStage'), bar: $('cbtLbZoomO'),
        pixelW: () => (lbItem() ? lbItem().W : 0) }),
      window.CropView.zoomable({ viewport: $('cbtLbResView'), stage: $('cbtLbResStage'), bar: $('cbtLbZoomR'),
        pixelW: () => (lbItem() ? finalRect(lbItem()).w : 0) })
    ];

    let items = [];     // {id, file, base, type, W, H, auto, thumb, state, on, el}
    let seq = 0;
    let busy = null;    // 正在进行的识别任务（Promise）
    let lbIndex = -1;

    // ---------- 添加图片 ----------
    function addFiles(files) {
      const imgs = [...files].filter(f => f && f.type && f.type.startsWith('image/'));
      if (!imgs.length) { if (files.length) alert('请选择图片文件'); return; }
      imgs.forEach(file => {
        const it = {
          id: ++seq, file,
          base: (file.name || 'image').replace(/\.[^.]+$/, '') || 'image',
          type: file.type, W: 0, H: 0, auto: null, thumb: null, state: 'wait', on: true
        };
        it.el = document.createElement('div');
        it.el.className = 'cbt-card';
        list.appendChild(it.el);
        items.push(it);
        drawCard(it);
      });
      drop.hidden = true; work.hidden = false;
      runDetect(items.filter(it => it.state === 'wait'));
    }

    fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
    $('cbtAdd').addEventListener('click', () => fileInput.click());
    ['dragenter', 'dragover'].forEach(ev => container.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.add('over');
    }));
    ['dragleave', 'drop'].forEach(ev => container.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.remove('over');
    }));
    container.addEventListener('drop', e => addFiles(e.dataTransfer.files));

    function onPaste(e) {
      if (!container.isConnected) { document.removeEventListener('paste', onPaste); return; }
      if (container.hidden) return; // 当前在「单张裁剪」
      const files = [...(e.clipboardData || {}).items || []]
        .filter(i => i.type.startsWith('image/')).map(i => i.getAsFile());
      if (files.length) addFiles(files);
    }
    document.addEventListener('paste', onPaste);

    $('cbtClear').addEventListener('click', () => {
      items = [];
      list.innerHTML = '';
      closeLb();
      work.hidden = true; drop.hidden = false;
    });

    // ---------- 识别边框 ----------
    // 依次处理（大图一次全解码太占内存），每张：解码 → 生成缩略图 → 识别
    function runDetect(todo) {
      const job = (busy || Promise.resolve()).then(async () => {
        for (const it of todo) {
          if (!items.includes(it)) continue; // 已被移除
          it.state = 'busy'; drawCard(it); updateStatus();
          await nextFrame();
          let bmp = null;
          try {
            bmp = await createImageBitmap(it.file);
            it.W = bmp.width; it.H = bmp.height;
            if (!it.thumb) {
              const s = Math.min(1, THUMB / Math.max(it.W, it.H));
              const c = document.createElement('canvas');
              c.width = Math.max(1, Math.round(it.W * s));
              c.height = Math.max(1, Math.round(it.H * s));
              const ctx = c.getContext('2d');
              ctx.imageSmoothingQuality = 'high';
              ctx.drawImage(bmp, 0, 0, c.width, c.height);
              it.thumb = c;
            }
            it.auto = window.cropDetectBorder(bmp, it.W, it.H, +tolInput.value);
            it.state = 'done';
          } catch (err) {
            console.error(err);
            it.state = 'error';
          } finally {
            if (bmp && bmp.close) bmp.close();
          }
          drawCard(it);
          updateStatus();
        }
      });
      busy = job.catch(() => {});
      return job;
    }

    tolInput.addEventListener('input', () => { $('cbtTolVal').textContent = tolInput.value; });
    tolInput.addEventListener('change', () => {
      const todo = items.filter(it => it.state !== 'wait'); // 还在排队的会自动用新灵敏度
      todo.forEach(it => { it.state = 'wait'; it.on = true; });
      runDetect(todo);
    });
    extraInput.addEventListener('change', () => {
      extraInput.value = Math.max(0, Math.round(+extraInput.value || 0));
      items.forEach(drawCard);
      updateStatus();
      if (!lb.hidden) showLb(lbIndex);
    });

    // 最终裁剪区域：自动识别结果 + 四边「再多去」，没有边框（或手动关闭）时返回整张图
    function finalRect(it) {
      if (!it.on || !hasBorder(it)) return { x: 0, y: 0, w: it.W, h: it.H };
      const e = Math.round(+extraInput.value || 0);
      const r = it.auto;
      const x0 = Math.min(r.x + e, it.W - 1), y0 = Math.min(r.y + e, it.H - 1);
      const x1 = Math.max(x0 + 1, r.x + r.w - e), y1 = Math.max(y0 + 1, r.y + r.h - e);
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }

    function hasBorder(it) {
      if (it.state !== 'done') return false;
      const e = Math.round(+extraInput.value || 0);
      if (e > 0) return !!it.auto;
      const r = it.auto;
      return !!r && !(r.x === 0 && r.y === 0 && r.w === it.W && r.h === it.H);
    }

    // ---------- 卡片 ----------
    function drawCard(it) {
      const el = it.el;
      let body, meta = '';
      if (it.state === 'wait' || it.state === 'busy') {
        body = `<div class="cbt-wait">${it.state === 'busy' ? '正在识别…' : '等待中…'}</div>`;
      } else if (it.state === 'error') {
        body = `<div class="cbt-wait cbt-err">这张图片无法读取</div>`;
      } else {
        body = `<div class="cbt-pair">
            <div class="cbt-thumb" title="原图"><canvas data-k="orig"></canvas></div>
            <div class="cbt-arrow">→</div>
            <div class="cbt-thumb crop-checker" data-res title="去边后"><canvas data-k="res"></canvas></div>
          </div>`;
        const r = finalRect(it);
        if (!it.auto) meta = '<span class="cbt-tag gray">整张几乎同一种颜色，保持原图</span>';
        else if (!hasBorder(it)) meta = '<span class="cbt-tag gray">没有发现边框，保持原图</span>';
        else if (!it.on) meta = '<span class="cbt-tag gray">已设为不去边，保持原图</span>';
        else meta = `<span class="cbt-tag">上 ${r.y} · 下 ${it.H - r.y - r.h} · 左 ${r.x} · 右 ${it.W - r.x - r.w} px</span>`;
        meta += `<span class="cbt-size">${it.W}×${it.H} → ${r.w}×${r.h}</span>`;
      }
      const ready = it.state === 'done';
      el.innerHTML = `
        <div class="cbt-name" title="${esc(it.file.name || it.base)}">${esc(it.file.name || it.base)}</div>
        ${body}
        <div class="cbt-meta">${meta}</div>
        <div class="cbt-btns">
          ${ready && hasBorder(it) ? `<label class="crop-check"><input type="checkbox" data-act="on" ${it.on ? 'checked' : ''}> 去边</label>` : ''}
          <span class="cbt-sp"></span>
          ${ready ? '<button type="button" class="crop-btn" data-act="view">放大对比</button><button type="button" class="crop-btn" data-act="dl">下载</button>' : ''}
          <button type="button" class="crop-btn" data-act="del" title="从列表移除">移除</button>
        </div>`;
      if (ready) {
        const o = el.querySelector('canvas[data-k="orig"]'), res = el.querySelector('canvas[data-k="res"]');
        o.width = it.thumb.width; o.height = it.thumb.height;
        o.getContext('2d').drawImage(it.thumb, 0, 0);
        drawPart(res, it.thumb, it, finalRect(it), THUMB);
        window.CropView.applyBg([res.parentNode], bg.get());
      }
    }

    // 把 rect（原图坐标）对应的部分从 src（原图或缩略图）画到 canvas，最长边 ≤ max
    function drawPart(canvas, src, it, r, max) {
      const k = src.width / it.W;
      const s = Math.min(1, max / Math.max(r.w, r.h), Math.sqrt(40e6 / (r.w * r.h)));
      canvas.width = Math.max(1, Math.round(r.w * s));
      canvas.height = Math.max(1, Math.round(r.h * s));
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, r.x * k, r.y * k, r.w * k, r.h * k, 0, 0, canvas.width, canvas.height);
    }

    list.addEventListener('click', e => {
      const card = e.target.closest('.cbt-card');
      if (!card) return;
      const idx = items.findIndex(it => it.el === card);
      if (idx < 0) return;
      const it = items[idx];
      const act = (e.target.closest('[data-act]') || {}).dataset?.act || (e.target.closest('.cbt-pair') ? 'view' : '');
      if (act === 'view') showLb(idx);
      else if (act === 'dl') downloadOne(it);
      else if (act === 'del') {
        items.splice(idx, 1);
        card.remove();
        updateStatus();
        if (!items.length) $('cbtClear').click();
      }
    });
    list.addEventListener('change', e => {
      if (e.target.dataset.act !== 'on') return;
      const it = items.find(i => i.el === e.target.closest('.cbt-card'));
      if (!it) return;
      it.on = e.target.checked;
      drawCard(it);
      updateStatus();
    });

    function updateStatus() {
      const n = items.length;
      const pending = items.filter(it => it.state === 'wait' || it.state === 'busy').length;
      const cut = items.filter(it => it.on && hasBorder(it)).length;
      const bad = items.filter(it => it.state === 'error').length;
      let t = `共 ${n} 张`;
      if (pending) t += `，正在识别（还剩 ${pending} 张）…`;
      else t += `，其中 ${cut} 张去除了边框，${n - cut - bad} 张保持原图` + (bad ? `，${bad} 张无法读取` : '');
      statusEl.textContent = t + '。点击图片可放大对比。';
      zipBtn.disabled = !!pending || !items.some(it => it.state === 'done');
    }

    // ---------- 导出 ----------
    function outType(it) {
      const f = formatSel.value;
      if (f !== 'same') return f;
      return FORMATS[it.type] ? it.type : 'image/png';
    }

    async function resultBlob(it) {
      const type = outType(it);
      // 不需要去边、格式也没变：直接用原文件，不重新压缩
      if (!(it.on && hasBorder(it)) && type === it.type) return { blob: it.file, ext: FORMATS[type] };
      const r = finalRect(it);
      const bmp = await createImageBitmap(it.file);
      try {
        const c = document.createElement('canvas');
        c.width = r.w; c.height = r.h;
        const ctx = c.getContext('2d');
        if (type === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, r.w, r.h); } // JPG 不支持透明
        ctx.drawImage(bmp, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
        const blob = await new Promise(res => c.toBlob(res, type, 0.92));
        if (!blob) throw new Error('导出失败，请换一种格式试试');
        return { blob, ext: FORMATS[type] };
      } finally {
        if (bmp.close) bmp.close();
      }
    }

    const outName = (it, ext) => `${it.base}${it.on && hasBorder(it) ? '_cropped' : ''}.${ext}`;

    async function downloadOne(it) {
      try {
        const { blob, ext } = await resultBlob(it);
        saveBlob(blob, outName(it, ext));
      } catch (err) {
        alert(err.message || '导出失败');
      }
    }

    zipBtn.addEventListener('click', async () => {
      const ready = items.filter(it => it.state === 'done');
      if (!ready.length) return;
      const label = zipBtn.textContent;
      zipBtn.disabled = true;
      try {
        await loadZip();
        const zip = new JSZip();
        const used = new Set();
        for (let i = 0; i < ready.length; i++) {
          zipBtn.textContent = `正在打包 ${i + 1}/${ready.length}…`;
          const { blob, ext } = await resultBlob(ready[i]);
          let name = outName(ready[i], ext), n = 2;
          while (used.has(name.toLowerCase())) name = outName(ready[i], ext).replace(/(\.[^.]+)$/, `(${n++})$1`);
          used.add(name.toLowerCase());
          zip.file(name, blob);
        }
        const blob = await zip.generateAsync({ type: 'blob' }); // 图片本身已压缩，直接存储即可
        saveBlob(blob, 'images_cropped.zip');
      } catch (err) {
        alert(err.message || '打包失败');
      } finally {
        zipBtn.textContent = label;
        updateStatus();
      }
    });

    // ---------- 放大对比 ----------
    async function showLb(idx) {
      const ready = items[idx];
      if (!ready || ready.state !== 'done') return;
      lbIndex = idx;
      lb.hidden = false;
      lbViews.forEach(v => v.reset());
      const it = ready;
      const r = finalRect(it);
      $('cbtLbTitle').textContent = it.file.name || it.base;
      $('cbtLbMeta').textContent = `${it.W}×${it.H} → ${r.w}×${r.h} px`;
      $('cbtLbPos').textContent = `第 ${idx + 1} / ${items.length} 张 · 左右方向键切换，Esc 关闭`;
      const o = $('cbtLbOrig'), res = $('cbtLbRes');
      // 先用缩略图顶上，再换成清晰的
      drawPart(o, it.thumb, it, { x: 0, y: 0, w: it.W, h: it.H }, BIG);
      drawPart(res, it.thumb, it, r, BIG);
      try {
        const bmp = await createImageBitmap(it.file);
        if (lbIndex === idx && !lb.hidden) {
          // 清晰版用原始像素（太大的图有上限），放大后能看清边缘
          drawPart(o, bmp, it, { x: 0, y: 0, w: it.W, h: it.H }, FULL);
          drawPart(res, bmp, it, finalRect(it), FULL);
          lbViews.forEach(v => v.apply());
        }
        if (bmp.close) bmp.close();
      } catch (err) { /* 保留缩略图 */ }
    }

    function closeLb() { lb.hidden = true; lbIndex = -1; }
    function step(d) {
      if (!items.length) return;
      let i = lbIndex;
      for (let k = 0; k < items.length; k++) {
        i = (i + d + items.length) % items.length;
        if (items[i].state === 'done') return showLb(i);
      }
    }
    $('cbtLbClose').addEventListener('click', closeLb);
    $('cbtLbPrev').addEventListener('click', () => step(-1));
    $('cbtLbNext').addEventListener('click', () => step(1));
    $('cbtLbDl').addEventListener('click', () => { if (items[lbIndex]) downloadOne(items[lbIndex]); });
    lb.addEventListener('click', e => { if (e.target === lb) closeLb(); });
    function onKey(e) {
      if (!container.isConnected) { document.removeEventListener('keydown', onKey); return; }
      if (lb.hidden) return;
      if (e.key === 'Escape') closeLb();
      else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
    }
    document.addEventListener('keydown', onKey);
    let touchX = null;
    lb.addEventListener('touchstart', e => {
      // 放大后单指是拖动画面，不切换图片
      touchX = e.target.closest('.cv-zoomed') || e.touches.length > 1 ? null : e.touches[0].clientX;
    }, { passive: true });
    lb.addEventListener('touchend', e => {
      if (touchX === null) return;
      const dx = e.changedTouches[0].clientX - touchX;
      touchX = null;
      if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
    });
  }

  window.cropBatchRender = render;
})();
