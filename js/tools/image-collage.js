/**
 * 图片处理 → 图片拼接（拼图）
 * 上传多张图片，调整顺序，选择布局（自由拼图 / 横向拼接 / 纵向拼接 / 宫格），导出成一张图。
 * 自由拼图：先定整张图的比例和尺寸，再按「每行几张」分格，拖动格子之间的分隔线改每格大小，
 * 在格子里拖动图片调整显示的部分，滚轮缩放。
 * 横向、纵向拼接保留每张图片的完整画面（只等比缩放，不裁剪）。
 * 纯浏览器端处理，图片不会上传到任何服务器。
 */
(function () {
  const FORMATS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  const THUMB_SIDE = 1000;     // 每张图的预览缩略图最长边
  const PREVIEW_SIDE = 1400;   // 预览画布最长边
  const MAX_SIDE = 16000;      // 浏览器画布单边上限（留余量）
  const MAX_AREA = 120e6;      // 画布总像素上限（约 1.2 亿）
  const ASPECTS = [['auto', '按第一张'], ['1:1', '1:1'], ['4:3', '4:3'], ['3:4', '3:4'], ['16:9', '16:9'], ['9:16', '9:16']];
  const CANVAS_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3'];
  const MIN_CELL = 0.04; // 拖动分隔线时每格最小占比

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const even = n => Array.from({ length: n }, () => 1 / n);

  /** 默认分组：n 张图大致排成方阵，多出来的放在后面几行。例如 5 → [2,3] */
  function defaultPattern(n) {
    if (n <= 0) return [];
    const per = Math.ceil(Math.sqrt(n));
    const g = Math.ceil(n / per);
    const base = Math.floor(n / g), extra = n % g;
    return Array.from({ length: g }, (_, i) => base + (i >= g - extra ? 1 : 0));
  }

  /** 把「2,3」「2 3」「2+3」之类的文字解析成每组张数 */
  function parsePattern(text) {
    const nums = String(text).split(/[^0-9]+/).filter(Boolean).map(Number);
    if (!nums.length || nums.some(x => x < 1 || x > 30) || nums.length > 30) return null;
    return nums;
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

  /**
   * 计算布局（单位：输出图片的像素）
   * 返回 { W, H, items: [{ i, sx, sy, sw, sh, dx, dy, dw, dh }] }，
   * s* 是在原图上取的区域，d* 是画到结果图上的位置。
   */
  function computeLayout(sizes, o) {
    const n = sizes.length;
    const gap = o.gap, pad = o.pad;
    const items = [], slots = []; // slots：每张图占的格子（边框画在格子之外）
    let W, H;

    if (o.mode === 'free') return freeLayout(sizes, o);
    if (o.mode === 'h' || o.mode === 'v') {
      const horiz = o.mode === 'h';
      // 横向：统一高度；纵向：统一宽度
      const side = s => horiz ? s.h : s.w;
      let base;
      if (o.unify === 'max') base = Math.max(...sizes.map(side));
      else if (o.unify === 'custom') base = Math.max(1, o.size);
      else if (o.unify === 'none') base = 0;
      else base = Math.min(...sizes.map(side));

      const dims = sizes.map(s => {
        if (!base) return { w: s.w, h: s.h };
        const k = base / side(s);
        return horiz ? { w: Math.max(1, Math.round(s.w * k)), h: base }
                     : { w: base, h: Math.max(1, Math.round(s.h * k)) };
      });
      const cross = Math.max(...dims.map(d => horiz ? d.h : d.w));
      let pos = pad;
      dims.forEach((d, i) => {
        const room = cross - (horiz ? d.h : d.w);
        const off = o.align === 'start' ? 0 : o.align === 'end' ? room : Math.round(room / 2);
        items.push({
          i, sx: 0, sy: 0, sw: sizes[i].w, sh: sizes[i].h,
          dx: horiz ? pos : pad + off, dy: horiz ? pad + off : pos, dw: d.w, dh: d.h
        });
        slots.push(horiz ? { x: pos, y: pad, w: d.w, h: cross } : { x: pad, y: pos, w: cross, h: d.h });
        pos += (horiz ? d.w : d.h) + gap;
      });
      const main = pos - gap + pad;
      W = horiz ? main : cross + pad * 2;
      H = horiz ? cross + pad * 2 : main;
    } else {
      // 宫格：每格大小相同
      const cols = Math.max(1, Math.min(n, o.cols));
      const rows = Math.ceil(n / cols);
      let ar; // 宽 / 高
      if (o.aspect === 'auto') ar = sizes[0].w / sizes[0].h;
      else { const [a, b] = o.aspect.split(':').map(Number); ar = a / b; }
      const cw = Math.max(1, o.cell);
      const ch = Math.max(1, Math.round(cw / ar));
      sizes.forEach((s, i) => {
        const r = Math.floor(i / cols), c = i % cols;
        // 最后一行不满时居中
        const inRow = r === rows - 1 ? n - r * cols : cols;
        const shift = Math.round((cols - inRow) * (cw + gap) / 2);
        const x = pad + shift + c * (cw + gap), y = pad + r * (ch + gap);
        slots.push({ x, y, w: cw, h: ch });
        if (o.fit === 'cover') {
          // 填满格子，多出的部分从中间裁掉
          const k = Math.max(cw / s.w, ch / s.h);
          const sw = Math.min(s.w, cw / k), sh = Math.min(s.h, ch / k);
          items.push({ i, sx: (s.w - sw) / 2, sy: (s.h - sh) / 2, sw, sh, dx: x, dy: y, dw: cw, dh: ch });
        } else {
          // 完整显示，空余处留背景色
          const k = Math.min(cw / s.w, ch / s.h);
          const dw = Math.max(1, Math.round(s.w * k)), dh = Math.max(1, Math.round(s.h * k));
          items.push({ i, sx: 0, sy: 0, sw: s.w, sh: s.h,
            dx: x + Math.round((cw - dw) / 2), dy: y + Math.round((ch - dh) / 2), dw, dh });
        }
      });
      W = pad * 2 + cols * cw + (cols - 1) * gap;
      H = pad * 2 + rows * ch + (rows - 1) * gap;
    }
    return { W, H, items, slots };
  }

  /** 把源图放进格子：cover 时按 z（放大倍数）和 fx/fy（取景中心 0~1）决定取哪一块 */
  function fitInCell(i, s, x, y, cw, ch, fit) {
    if (fit === 'contain') {
      const k = Math.min(cw / s.w, ch / s.h);
      const dw = Math.max(1, Math.round(s.w * k)), dh = Math.max(1, Math.round(s.h * k));
      return { i, sx: 0, sy: 0, sw: s.w, sh: s.h, dx: x + Math.round((cw - dw) / 2), dy: y + Math.round((ch - dh) / 2), dw, dh };
    }
    const k = Math.max(cw / s.w, ch / s.h) * (s.z || 1);
    const sw = Math.min(s.w, cw / k), sh = Math.min(s.h, ch / k);
    const fx = s.fx == null ? 0.5 : s.fx, fy = s.fy == null ? 0.5 : s.fy;
    const sx = clamp(fx * s.w - sw / 2, 0, s.w - sw), sy = clamp(fy * s.h - sh / 2, 0, s.h - sh);
    return { i, sx, sy, sw, sh, dx: x, dy: y, dw: cw, dh: ch, k };
  }

  /**
   * 自由拼图布局。o.groups = [{ f: 占比, cells: [占比…] }]，o.dir = 'rows'（一行一行）或 'cols'（一列一列）。
   * 另外返回 cells（每个格子的位置）和 dividers（分隔线，供拖动）。
   */
  function freeLayout(sizes, o) {
    const W = o.W, H = o.H, gap = o.gap, pad = o.pad;
    const rows = o.dir !== 'cols';
    // main：组排列的方向（按行时是竖直方向）；cross：组内格子排列的方向
    const mainLen = rows ? H : W, crossLen = rows ? W : H;
    const G = o.groups.length;
    const mainAvail = Math.max(G, mainLen - pad * 2 - gap * (G - 1));
    const items = [], cells = [], dividers = [];
    const spans = (fr, start, avail) => {
      // 按累计占比取整，保证没有缝隙、总长不变
      const out = []; let acc = 0, prev = 0;
      fr.forEach((f, j) => {
        acc += f;
        const end = j === fr.length - 1 ? avail : Math.round(acc * avail);
        out.push([start + prev + j * gap, Math.max(1, end - prev)]);
        prev = end;
      });
      return out;
    };
    const gs = spans(o.groups.map(g => g.f), pad, mainAvail);
    let idx = 0;
    o.groups.forEach((g, gi) => {
      const [m0, mLen] = gs[gi];
      const C = g.cells.length;
      const crossAvail = Math.max(C, crossLen - pad * 2 - gap * (C - 1));
      const cs = spans(g.cells, pad, crossAvail);
      cs.forEach(([c0, cLen], ci) => {
        const x = rows ? c0 : m0, y = rows ? m0 : c0;
        const w = rows ? cLen : mLen, h = rows ? mLen : cLen;
        cells.push({ x, y, w, h, idx, g: gi, c: ci });
        if (idx < sizes.length) items.push(fitInCell(idx, sizes[idx], x, y, w, h, o.fit));
        idx++;
        if (ci < C - 1) {
          const p = c0 + cLen + gap / 2;
          dividers.push({ kind: 'cell', g: gi, c: ci, horiz: !rows,
            x: rows ? p : m0, y: rows ? m0 : p, len: mLen });
        }
      });
      if (gi < G - 1) {
        const p = m0 + mLen + gap / 2;
        dividers.push({ kind: 'group', g: gi, horiz: rows, x: rows ? 0 : p, y: rows ? p : 0, len: rows ? W : H });
      }
    });
    return { W, H, items, cells, slots: cells, dividers, spare: Math.max(0, sizes.length - idx), empty: Math.max(0, idx - sizes.length) };
  }

  function render(container) {
    container.innerHTML = `
      <div class="crop-tool collage-tool">
        <label class="crop-drop" id="colDrop">
          <input type="file" accept="image/*" id="colFile" multiple hidden>
          <div class="crop-drop-icon">🧩</div>
          <div><strong>点击选择多张图片</strong>，或把图片拖到这里</div>
          <div class="crop-hint">可以一次选多张，之后还能继续添加 · 也支持 Ctrl+V 粘贴截图 · 图片只在你的浏览器里处理，不会上传</div>
        </label>

        <div class="crop-work" id="colWork" hidden>
          <div class="crop-toolbar">
            <span class="crop-label">布局</span>
            <div class="crop-ratios" id="colModes">
              <button type="button" data-mode="free">🧩 自由拼图</button>
              <button type="button" data-mode="h">⇔ 横向拼接</button>
              <button type="button" data-mode="v">⇕ 纵向拼接</button>
              <button type="button" data-mode="grid">▦ 宫格</button>
            </div>
          </div>

          <div class="crop-toolbar" data-for="free">
            <span class="crop-label">整张图比例</span>
            <div class="crop-ratios" id="colCanvasRatios">
              ${CANVAS_RATIOS.map(v => `<button type="button" data-v="${v}">${v}</button>`).join('')}
              <button type="button" data-v="custom">自定义</button>
            </div>
            <div class="crop-fields">
              <label>宽 <input type="number" id="colW" min="50" max="${MAX_SIDE}" value="2000"></label>
              <label>× 高 <input type="number" id="colH" min="50" max="${MAX_SIDE}" value="2000"> 像素</label>
            </div>
          </div>

          <div class="crop-toolbar" data-for="free">
            <span class="crop-label">分格</span>
            <div class="crop-ratios" id="colDir">
              <button type="button" data-v="rows">☰ 按行排</button>
              <button type="button" data-v="cols">⫼ 按列排</button>
            </div>
            <label class="crop-fields collage-pattern"><span id="colPatternLabel">每行张数</span>
              <input type="text" id="colPattern" value="" placeholder="如 2,3" title="用逗号隔开，例如 2,3 表示第一行 2 张、第二行 3 张">
            </label>
            <div class="crop-ratios" id="colPatternSugg"></div>
            <button type="button" class="crop-btn" id="colEven">格子大小均分</button>
            <select id="colFreeFit" class="collage-select">
              <option value="cover">填满格子（可拖动选取显示部分）</option>
              <option value="contain">完整显示（空白处留底色）</option>
            </select>
          </div>

          <div class="crop-toolbar" data-for="h v">
            <span class="crop-label" id="colUnifyLabel">统一高度</span>
            <select id="colUnify" class="collage-select">
              <option value="min">以最小的为准（不放大，最清晰）</option>
              <option value="max">以最大的为准（小图会放大）</option>
              <option value="custom">自定义</option>
              <option value="none">不缩放（保持原尺寸）</option>
            </select>
            <label class="crop-fields" id="colSizeWrap"><input type="number" id="colSize" min="10" max="${MAX_SIDE}" value="1000"> 像素</label>
            <span class="crop-label" id="colAlignWrap">对齐
              <select id="colAlign" class="collage-select">
                <option value="center">居中</option>
                <option value="start">靠上</option>
                <option value="end">靠下</option>
              </select>
            </span>
          </div>

          <div class="crop-toolbar" data-for="grid">
            <div class="crop-fields">
              <label>每行 <input type="number" id="colCols" min="1" max="50" value="3"> 张</label>
              <label>每格宽 <input type="number" id="colCell" min="10" max="${MAX_SIDE}" value="600"> 像素</label>
            </div>
            <span class="crop-label">格子比例</span>
            <div class="crop-ratios" id="colAspects">
              ${ASPECTS.map(([v, t]) => `<button type="button" data-v="${v}">${t}</button>`).join('')}
            </div>
            <select id="colFit" class="collage-select">
              <option value="contain">完整显示（空白处留底色）</option>
              <option value="cover">填满格子（裁掉多余部分）</option>
            </select>
          </div>

          <div class="crop-toolbar collage-border-bar">
            <label class="collage-switch"><input type="checkbox" id="colBorderOn"> <strong>图片之间加边框</strong></label>
            <div class="collage-border-opts" id="colBorderOpts" hidden>
              <div class="collage-border-row">
                <span class="crop-label">宽度</span>
                <div class="crop-ratios" id="colBorderPresets">
                  <button type="button" data-p="0.005">细</button>
                  <button type="button" data-p="0.01">中</button>
                  <button type="button" data-p="0.02">粗</button>
                  <button type="button" data-p="0.04">特粗</button>
                </div>
                <label class="collage-range">图片之间 <input type="range" id="colGapRange" min="0" max="200" value="0"><input type="number" id="colGap" min="0" max="500" value="0"> 像素</label>
              </div>
              <div class="collage-border-row">
                <label class="collage-check"><input type="checkbox" id="colOuter" checked> 四周也加外框</label>
                <label class="collage-check" id="colPadSameWrap"><input type="checkbox" id="colPadSame" checked> 和中间一样宽</label>
                <label class="collage-range" id="colPadWrap" hidden>外框 <input type="range" id="colPadRange" min="0" max="200" value="0"><input type="number" id="colPad" min="0" max="500" value="0"> 像素</label>
              </div>
              <div class="collage-border-row">
                <span class="crop-label">颜色</span>
                <div class="bdr-swatches" id="colBorderSw">
                  ${['#ffffff', '#000000', '#e5e7eb', '#6b7280', '#f5efe0', '#fbcfe8', '#bfdbfe', '#bbf7d0'].map(c =>
                    `<button type="button" class="bdr-sw" data-c="${c}" style="background:${c}" title="${c}"></button>`).join('')}
                </div>
                <label class="crop-fields">其他颜色 <input type="color" id="colBorderColor" value="#ffffff"></label>
              </div>
            </div>
          </div>

          <div class="crop-toolbar">
            <div class="crop-fields">
              <label title="图片没有填满格子时，空白处的颜色">底色 <input type="color" id="colBg" value="#ffffff"></label>
              <label class="collage-check"><input type="checkbox" id="colTransparent"> 透明底（PNG/WebP）</label>
            </div>
          </div>

          <div class="crop-compare">
            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>图片顺序</strong>
                <span class="crop-pane-meta" id="colCount"></span>
              </div>
              <div class="collage-list" id="colList"></div>
              <div class="crop-hint">拖动图片可以调整顺序，也可以用 ◀ ▶ 按钮移动，✕ 删除。</div>
              <div class="crop-actions">
                <button type="button" class="crop-btn" id="colAdd">＋ 添加图片</button>
                <button type="button" class="crop-btn" id="colReverse">倒序</button>
                <button type="button" class="crop-btn" id="colClear">全部清空</button>
              </div>
            </section>

            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>拼接效果</strong>
                <span class="crop-pane-meta" id="colInfo"></span>
              </div>
              <div class="crop-pane-body crop-checker collage-preview" id="colBody">
                <div class="collage-stage" id="colStage">
                  <canvas id="colCanvas"></canvas>
                  <div class="collage-overlay" id="colOverlay"></div>
                </div>
              </div>
              <div class="crop-hint" id="colFreeHint" data-for="free">拖动<b>蓝色分隔线</b>改变每一格的大小（双击分隔线恢复均分）；在格子里<b>拖动图片</b>选择显示的部分，<b>滚轮</b>放大缩小格子里的图。想放大整张检查，用上面的「＋」或 Ctrl+滚轮，放大后按住空格拖动。</div>
              <div class="crop-hint" id="colWarn"></div>
              <div class="crop-actions">
                <select id="colFormat" aria-label="保存格式">
                  <option value="image/png">PNG（无损）</option>
                  <option value="image/jpeg">JPG（体积小）</option>
                  <option value="image/webp">WebP</option>
                </select>
                <button type="button" class="crop-btn primary" id="colDownload">下载拼接图</button>
              </div>
            </section>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('colDrop'), fileInput = $('colFile'), work = $('colWork');
    const list = $('colList'), canvas = $('colCanvas');
    const stage = $('colStage'), overlay = $('colOverlay'), body = $('colBody');
    const ui = {
      unify: $('colUnify'), size: $('colSize'), align: $('colAlign'),
      cols: $('colCols'), cell: $('colCell'), fit: $('colFit'),
      gap: $('colGap'), pad: $('colPad'), bg: $('colBg'), transparent: $('colTransparent'),
      borderOn: $('colBorderOn'), outer: $('colOuter'), padSame: $('colPadSame'),
      gapRange: $('colGapRange'), padRange: $('colPadRange'), borderColor: $('colBorderColor'),
      format: $('colFormat'),
      W: $('colW'), H: $('colH'), pattern: $('colPattern'), freeFit: $('colFreeFit')
    };

    let images = [];  // { id, name, img, url, w, h, thumb }
    let nextId = 1;
    let mode = 'free', aspect = 'auto';
    // 自由拼图状态
    let canvasRatio = '1:1';
    const free = { dir: 'rows', groups: [], n: -1 };
    const views = new Map(); // 图片 id → { fx, fy, z }
    let lastLayout = null;
    let cellTouched = false; // 用户是否手动改过格子宽度

    // ---------- 放大查看 / 预览底色 ----------
    // 自由拼图「填满格子」时，在图上拖动 / 滚轮是调整格子里的图片，放大整张用按钮、Ctrl+滚轮或双指
    const adjustsCell = e => overlay.contains(e.target) && mode === 'free' &&
      (ui.freeFit.value === 'cover' || !!e.target.closest('.collage-divider'));
    const view = CropView.pane({
      body, stage,
      pixelW: () => lastLayout ? lastLayout.W * outputScale(lastLayout) : 0,
      canPan: e => !adjustsCell(e), canDbl: e => !adjustsCell(e),
      canWheel: e => e.ctrlKey || e.metaKey || !adjustsCell(e),
      onChange: () => sharp.request(),
      onPinch: () => endDrag()
    });
    const sharp = CropView.sharp({
      view,
      needed: () => lastLayout && images.length > 0,
      render() {
        const L = lastLayout;
        const k = Math.min(outputScale(L), CropView.hiSide(L.W, L.H) / Math.max(L.W, L.H));
        paint(canvas.getContext('2d'), L, k, false, ui.format.value, true);
      }
    });
    CropView.bgBar(container.querySelector('.crop-compare'), () => [body], '点「＋」放大拼接效果，可以检查接缝和边缘。');

    // ---------- 载入图片 ----------
    function loadOne(file) {
      return new Promise(resolve => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
          const w = img.naturalWidth, h = img.naturalHeight;
          const s = Math.min(1, THUMB_SIDE / Math.max(w, h));
          const thumb = document.createElement('canvas');
          thumb.width = Math.max(1, Math.round(w * s));
          thumb.height = Math.max(1, Math.round(h * s));
          const ctx = thumb.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, thumb.width, thumb.height);
          resolve({ id: nextId++, name: file.name || '粘贴的图片', img, url, w, h, thumb });
        };
        img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
        img.src = url;
      });
    }

    async function addFiles(files) {
      files = [...(files || [])].filter(f => f && f.type.startsWith('image/'));
      if (!files.length) { alert('请选择图片文件'); return; }
      const loaded = await Promise.all(files.map(loadOne));
      const bad = loaded.filter(x => !x).length;
      images.push(...loaded.filter(Boolean));
      if (bad) alert(`有 ${bad} 个文件无法读取，已跳过`);
      if (!images.length) return;
      drop.hidden = true; work.hidden = false;
      if (!cellTouched) {
        // 默认格子宽度：第一张图宽度，限制在 300~1200 之间
        ui.cell.value = Math.max(300, Math.min(1200, images[0].w));
      }
      syncFreeGroups();
      renderList();
      update();
    }

    fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
    $('colAdd').addEventListener('click', () => fileInput.click());
    const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
    ['dragenter', 'dragover'].forEach(ev => container.addEventListener(ev, e => {
      if (!hasFiles(e)) return;
      e.preventDefault(); drop.classList.add('over');
    }));
    ['dragleave', 'drop'].forEach(ev => container.addEventListener(ev, e => {
      if (!hasFiles(e)) return;
      e.preventDefault(); drop.classList.remove('over');
    }));
    container.addEventListener('drop', e => { if (hasFiles(e)) addFiles(e.dataTransfer.files); });
    function onPaste(e) {
      if (!container.isConnected) { document.removeEventListener('paste', onPaste); return; }
      const files = [...(e.clipboardData || {}).items || []]
        .filter(i => i.type.startsWith('image/')).map(i => i.getAsFile());
      if (files.length) addFiles(files);
    }
    document.addEventListener('paste', onPaste);

    // ---------- 图片列表（排序） ----------
    function renderList() {
      $('colCount').textContent = `共 ${images.length} 张`;
      list.innerHTML = '';
      images.forEach((im, idx) => {
        const card = document.createElement('div');
        card.className = 'collage-item';
        card.draggable = true;
        card.dataset.id = im.id;
        card.title = `${im.name} · ${im.w} × ${im.h} 像素`;
        const t = document.createElement('img');
        t.src = im.url; t.alt = ''; t.draggable = false;
        card.innerHTML = `<span class="collage-num">${idx + 1}</span>`;
        card.prepend(t);
        const bar = document.createElement('div');
        bar.className = 'collage-item-bar';
        bar.innerHTML = `
          <button type="button" data-act="prev" title="往前移" ${idx === 0 ? 'disabled' : ''}>◀</button>
          <span>${im.w}×${im.h}</span>
          <button type="button" data-act="next" title="往后移" ${idx === images.length - 1 ? 'disabled' : ''}>▶</button>
          <button type="button" data-act="del" title="删除" class="collage-del">✕</button>`;
        card.appendChild(bar);
        list.appendChild(card);
      });
    }

    function move(from, to) {
      if (to < 0 || to >= images.length || from === to) return;
      const [it] = images.splice(from, 1);
      images.splice(to, 0, it);
      renderList(); update();
    }

    list.addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const id = +b.closest('.collage-item').dataset.id;
      const idx = images.findIndex(x => x.id === id);
      if (b.dataset.act === 'prev') move(idx, idx - 1);
      else if (b.dataset.act === 'next') move(idx, idx + 1);
      else if (b.dataset.act === 'del') {
        URL.revokeObjectURL(images[idx].url);
        images.splice(idx, 1);
        views.delete(id);
        if (!images.length) { view.reset(); work.hidden = true; drop.hidden = false; return; }
        syncFreeGroups();
        renderList(); update();
      }
    });

    // 拖动排序（鼠标）
    let dragId = null;
    list.addEventListener('dragstart', e => {
      const card = e.target.closest('.collage-item');
      if (!card) return;
      dragId = +card.dataset.id;
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(dragId));
    });
    list.addEventListener('dragover', e => {
      if (dragId == null) return;
      e.preventDefault();
      const card = e.target.closest('.collage-item');
      list.querySelectorAll('.drop-before,.drop-after').forEach(c => c.classList.remove('drop-before', 'drop-after'));
      if (!card || +card.dataset.id === dragId) return;
      const r = card.getBoundingClientRect();
      card.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-before' : 'drop-after');
    });
    list.addEventListener('drop', e => {
      if (dragId == null) return;
      e.preventDefault();
      const card = e.target.closest('.collage-item');
      if (card && +card.dataset.id !== dragId) {
        const from = images.findIndex(x => x.id === dragId);
        const r = card.getBoundingClientRect();
        let to = images.findIndex(x => x.id === +card.dataset.id);
        if (e.clientX >= r.left + r.width / 2) to++;
        if (from < to) to--;
        move(from, to);
      }
    });
    list.addEventListener('dragend', () => {
      dragId = null;
      list.querySelectorAll('.dragging,.drop-before,.drop-after')
        .forEach(c => c.classList.remove('dragging', 'drop-before', 'drop-after'));
    });

    $('colReverse').addEventListener('click', () => { images.reverse(); renderList(); update(); });
    $('colClear').addEventListener('click', () => {
      images.forEach(im => URL.revokeObjectURL(im.url));
      images = [];
      views.clear();
      free.n = -1;
      view.reset();
      work.hidden = true; drop.hidden = false;
    });

    // ---------- 设置 ----------
    const num = (input, min, max, def) => {
      const v = Math.round(+input.value);
      return Number.isFinite(v) && input.value !== '' ? Math.max(min, Math.min(max, v)) : def;
    };
    // ---------- 自由拼图：分组 ----------
    function setPattern(pat) {
      free.groups = pat.map(c => ({ f: 1 / pat.length, cells: even(c) }));
      ui.pattern.value = pat.join(',');
    }
    /** 图片数量变了：如果当前分格放不下 / 多出来，就换成默认分格 */
    function syncFreeGroups() {
      const n = images.length;
      if (n === free.n) return;
      const total = free.groups.reduce((a, g) => a + g.cells.length, 0);
      if (total !== n) setPattern(defaultPattern(n));
      free.n = n;
      renderSuggestions();
    }
    function renderSuggestions() {
      const n = images.length;
      const set = new Map();
      const add = p => { if (p.length && p.reduce((a, b) => a + b, 0) === n) set.set(p.join(','), p); };
      add(defaultPattern(n));
      add([n]);
      if (n > 1) add(Array(n).fill(1));
      if (n >= 3) { add([1, n - 1]); add([n - 1, 1]); }
      if (n >= 4 && n % 2 === 0) add([n / 2, n / 2]);
      if (n >= 5) { add([2, n - 2]); add([n - 2, 2]); }
      if (n >= 6) add([1, n - 2, 1]);
      $('colPatternSugg').innerHTML = [...set.keys()].slice(0, 7)
        .map(k => `<button type="button" data-v="${k}" title="每${free.dir === 'cols' ? '列' : '行'} ${k.replace(/,/g, '、')} 张">${k.replace(/,/g, '+')}</button>`).join('');
    }

    function options() {
      return {
        mode, aspect,
        W: num(ui.W, 50, MAX_SIDE, 2000),
        H: num(ui.H, 50, MAX_SIDE, 2000),
        dir: free.dir, groups: free.groups,
        unify: ui.unify.value,
        size: num(ui.size, 10, MAX_SIDE, 1000),
        align: ui.align.value,
        cols: num(ui.cols, 1, 50, 3),
        cell: num(ui.cell, 10, MAX_SIDE, 600),
        fit: mode === 'free' ? ui.freeFit.value : ui.fit.value,
        gap: ui.borderOn.checked ? num(ui.gap, 0, 500, 0) : 0,
        pad: !ui.borderOn.checked || !ui.outer.checked ? 0
          : ui.padSame.checked ? num(ui.gap, 0, 500, 0) : num(ui.pad, 0, 500, 0)
      };
    }

    function syncControls() {
      container.querySelectorAll('#colModes button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
      container.querySelectorAll('#colAspects button').forEach(b => b.classList.toggle('active', b.dataset.v === aspect));
      container.querySelectorAll('[data-for]').forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(mode); });
      container.querySelectorAll('#colCanvasRatios button').forEach(b => b.classList.toggle('active', b.dataset.v === canvasRatio));
      container.querySelectorAll('#colDir button').forEach(b => b.classList.toggle('active', b.dataset.v === free.dir));
      $('colBorderOpts').hidden = !ui.borderOn.checked;
      $('colPadSameWrap').hidden = !ui.outer.checked;
      $('colPadWrap').hidden = !ui.outer.checked || ui.padSame.checked;
      ui.gapRange.value = ui.gap.value; ui.padRange.value = ui.pad.value;
      const bc = ui.borderColor.value.toLowerCase();
      container.querySelectorAll('#colBorderSw .bdr-sw').forEach(b => b.classList.toggle('active', b.dataset.c === bc));
      $('colPatternLabel').textContent = free.dir === 'cols' ? '每列张数' : '每行张数';
      const cur = free.groups.map(g => g.cells.length).join(',');
      container.querySelectorAll('#colPatternSugg button').forEach(b => b.classList.toggle('active', b.dataset.v === cur));
      const horiz = mode === 'h';
      $('colUnifyLabel').textContent = horiz ? '统一高度' : '统一宽度';
      $('colSizeWrap').hidden = ui.unify.value !== 'custom';
      $('colAlignWrap').hidden = ui.unify.value !== 'none';
      const [s, e] = horiz ? ['靠上', '靠下'] : ['靠左', '靠右'];
      ui.align.options[1].textContent = s;
      ui.align.options[2].textContent = e;
    }

    $('colModes').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) { mode = b.dataset.mode; view.reset(); update(); }
    });
    $('colAspects').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) { aspect = b.dataset.v; update(); }
    });
    ui.unify.addEventListener('change', () => {
      if (ui.unify.value === 'custom' && images.length) {
        // 自定义尺寸的初始值 = 当前最小的那一边
        const side = mode === 'h' ? 'h' : 'w';
        ui.size.value = Math.min(...images.map(x => x[side]));
      }
      update();
    });
    ui.cell.addEventListener('input', () => { cellTouched = true; });

    // 整张图比例：保持长边不变，按比例算另一边
    $('colCanvasRatios').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      canvasRatio = b.dataset.v;
      if (canvasRatio !== 'custom') applyRatio('keepLong');
      update();
    });
    function applyRatio(keep) {
      if (canvasRatio === 'custom') return;
      const [a, b] = canvasRatio.split(':').map(Number);
      const W = num(ui.W, 50, MAX_SIDE, 2000), H = num(ui.H, 50, MAX_SIDE, 2000);
      if (keep === 'W') ui.H.value = clamp(Math.round(W * b / a), 50, MAX_SIDE);
      else if (keep === 'H') ui.W.value = clamp(Math.round(H * a / b), 50, MAX_SIDE);
      else {
        const L = Math.max(W, H);
        if (a >= b) { ui.W.value = L; ui.H.value = Math.round(L * b / a); }
        else { ui.H.value = L; ui.W.value = Math.round(L * a / b); }
      }
    }
    // 改宽或高时，选了比例就联动另一边；选「自定义」就各改各的
    ui.W.addEventListener('input', () => { if (ui.W.value !== '') { applyRatio('W'); update(); } });
    ui.H.addEventListener('input', () => { if (ui.H.value !== '') { applyRatio('H'); update(); } });
    [ui.W, ui.H].forEach(inp => inp.addEventListener('change', () => {
      inp.value = num(inp, 50, MAX_SIDE, 2000); applyRatio(inp === ui.W ? 'W' : 'H'); update();
    }));

    $('colDir').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || b.dataset.v === free.dir) return;
      free.dir = b.dataset.v;
      renderSuggestions(); update();
    });
    $('colPatternSugg').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) { setPattern(b.dataset.v.split(',').map(Number)); update(); }
    });
    ui.pattern.addEventListener('input', () => {
      const pat = parsePattern(ui.pattern.value);
      ui.pattern.classList.toggle('bad', !pat);
      if (!pat) return;
      const cur = free.groups.map(g => g.cells.length);
      if (pat.join() === cur.join()) return;
      free.groups = pat.map(c => ({ f: 1 / pat.length, cells: even(c) }));
      update();
    });
    ui.pattern.addEventListener('change', () => {
      if (!parsePattern(ui.pattern.value)) { ui.pattern.value = free.groups.map(g => g.cells.length).join(','); ui.pattern.classList.remove('bad'); }
    });
    $('colEven').addEventListener('click', () => {
      free.groups.forEach(g => { g.f = 1 / free.groups.length; g.cells = even(g.cells.length); });
      update();
    });
    // ---------- 边框 ----------
    // 打开边框时，如果宽度还是 0，按整张图短边的 1% 给一个默认值
    const shortSide = () => lastLayout ? Math.min(lastLayout.W, lastLayout.H) : 1000;
    ui.borderOn.addEventListener('change', () => {
      if (ui.borderOn.checked && !num(ui.gap, 0, 500, 0)) ui.gap.value = clamp(Math.round(shortSide() * 0.01), 2, 500);
      if (ui.borderOn.checked && !num(ui.pad, 0, 500, 0)) ui.pad.value = ui.gap.value;
      update();
    });
    $('colBorderPresets').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      // 预设按整张图短边的百分比算（先去掉现有边框，避免越点越大）
      const L = lastLayout, o = options();
      const base = L ? Math.min(L.W - (mode === 'free' ? 0 : o.pad * 2), L.H - (mode === 'free' ? 0 : o.pad * 2)) : 1000;
      ui.gap.value = clamp(Math.round(base * Number(b.dataset.p)), 1, 500);
      if (ui.padSame.checked) ui.pad.value = ui.gap.value;
      update();
    });
    [[ui.gapRange, ui.gap], [ui.padRange, ui.pad]].forEach(([range, inp]) => {
      range.addEventListener('input', () => { inp.value = range.value; if (inp === ui.gap && ui.padSame.checked) ui.pad.value = range.value; schedule(); });
    });
    ui.gap.addEventListener('input', () => { if (ui.padSame.checked && ui.gap.value !== '') ui.pad.value = ui.gap.value; });
    [ui.outer, ui.padSame].forEach(el => el.addEventListener('change', update));
    $('colBorderSw').addEventListener('click', e => {
      const b = e.target.closest('.bdr-sw');
      if (b) { ui.borderColor.value = b.dataset.c; update(); }
    });
    ui.borderColor.addEventListener('input', update);

    [ui.size, ui.cols, ui.cell, ui.gap, ui.pad].forEach(inp => {
      inp.addEventListener('input', () => { if (inp.value !== '') update(); });
      inp.addEventListener('change', update);
    });
    [ui.align, ui.fit, ui.freeFit, ui.bg, ui.transparent, ui.format].forEach(el => {
      el.addEventListener('input', update);
      el.addEventListener('change', update);
    });

    // 输出尺寸太大时整体等比缩小，避免浏览器画布崩溃
    function outputScale(L) {
      return Math.min(1, MAX_SIDE / L.W, MAX_SIDE / L.H, Math.sqrt(MAX_AREA / (L.W * L.H)));
    }

    // useThumb = 用缩略图画（快）；marks = 标出空格子（只在预览里用）
    function paint(ctx, L, k, useThumb, type, marks = useThumb) {
      const w = Math.max(1, Math.round(L.W * k)), h = Math.max(1, Math.round(L.H * k));
      ctx.canvas.width = w; ctx.canvas.height = h;
      const transparent = ui.transparent.checked && type !== 'image/jpeg';
      ctx.clearRect(0, 0, w, h);
      if (!transparent) { ctx.fillStyle = ui.bg.value; ctx.fillRect(0, 0, w, h); }
      if (ui.borderOn.checked && (L.slots || []).length) {
        // 先整张涂边框色，再把每个格子恢复成底色（或透明），剩下的就是边框
        ctx.fillStyle = ui.borderColor.value; ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = ui.bg.value;
        for (const c of L.slots) {
          const x0 = Math.round(c.x * k), y0 = Math.round(c.y * k);
          const x1 = Math.round((c.x + c.w) * k), y1 = Math.round((c.y + c.h) * k);
          if (transparent) ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
          else ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        }
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (L.cells && marks) {
        // 预览里把没有图片的空格子标出来（下载的图里不画）
        ctx.save();
        ctx.fillStyle = 'rgba(37,99,235,.08)'; ctx.strokeStyle = 'rgba(37,99,235,.6)';
        const u = Math.max(1, Math.max(w, h) / PREVIEW_SIDE); // 高清预览里文字和线条同样大小
        ctx.setLineDash([6 * u, 4 * u]); ctx.lineWidth = 1.5 * u;
        ctx.font = `${Math.round(14 * u)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        for (const c of L.cells) {
          if (c.idx < images.length) continue;
          const x = c.x * k, y = c.y * k, w = c.w * k, h = c.h * k;
          ctx.fillRect(x, y, w, h); ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
          ctx.fillStyle = 'rgba(37,99,235,.8)'; ctx.fillText('空格子', x + w / 2, y + h / 2); ctx.fillStyle = 'rgba(37,99,235,.08)';
        }
        ctx.restore();
      }
      for (const it of L.items) {
        const im = images[it.i];
        const src = useThumb ? im.thumb : im.img;
        const ts = useThumb ? im.thumb.width / im.w : 1;
        // 用整数像素边界，避免相邻图片之间出现细缝
        const x0 = Math.round(it.dx * k), y0 = Math.round(it.dy * k);
        const x1 = Math.round((it.dx + it.dw) * k), y1 = Math.round((it.dy + it.dh) * k);
        ctx.drawImage(src, it.sx * ts, it.sy * ts, it.sw * ts, it.sh * ts,
          x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
      }
    }

    // ---------- 预览 ----------
    function sizesWithViews() {
      return images.map(x => ({ w: x.w, h: x.h, ...(views.get(x.id) || {}) }));
    }

    // 预览画布按可用空间缩放显示，覆盖层和画布一样大
    function fitStage() {
      if (!lastLayout) return;
      const L = lastLayout;
      const maxW = Math.max(100, body.clientWidth - 20);
      const maxH = Math.max(200, window.innerHeight * 0.65);
      const s = Math.min(maxW / L.W, maxH / L.H, 1);
      stage.style.width = Math.round(L.W * s) + 'px';
      stage.style.height = Math.round(L.H * s) + 'px';
      view.apply();
    }
    new ResizeObserver(() => { if (container.isConnected) fitStage(); }).observe(body);

    // 分隔线把手
    function renderOverlay(L) {
      overlay.innerHTML = '';
      overlay.classList.toggle('active', mode === 'free');
      if (mode !== 'free' || !L.dividers) return;
      for (const d of L.dividers) {
        const el = document.createElement('div');
        el.className = 'collage-divider ' + (d.horiz ? 'h' : 'v');
        el.dataset.kind = d.kind; el.dataset.g = d.g; if (d.kind === 'cell') el.dataset.c = d.c;
        if (d.horiz) {
          el.style.left = (d.x / L.W * 100) + '%'; el.style.top = (d.y / L.H * 100) + '%';
          el.style.width = (d.len / L.W * 100) + '%';
        } else {
          el.style.left = (d.x / L.W * 100) + '%'; el.style.top = (d.y / L.H * 100) + '%';
          el.style.height = (d.len / L.H * 100) + '%';
        }
        el.title = '拖动改变格子大小，双击均分';
        overlay.appendChild(el);
      }
      const tip = document.createElement('div');
      tip.className = 'collage-tip'; tip.hidden = true; tip.id = 'colTip';
      overlay.appendChild(tip);
    }

    function update() {
      syncControls();
      if (!images.length) return;
      if (mode === 'free') syncFreeGroups();
      const L = computeLayout(sizesWithViews(), options());
      lastLayout = L;
      const s = outputScale(L);
      const outW = Math.round(L.W * s), outH = Math.round(L.H * s);
      const k = Math.min(1, PREVIEW_SIDE / Math.max(L.W, L.H));
      paint(canvas.getContext('2d'), L, k, true, ui.format.value);
      fitStage();
      sharp.invalidate();
      if (!drag) renderOverlay(L);
      $('colInfo').textContent = `结果 ${outW} × ${outH} 像素`;
      const freeWarn = mode !== 'free' ? '' :
        L.spare ? `格子比图片少：最后 ${L.spare} 张图片没有放进去。可以改「${free.dir === 'cols' ? '每列' : '每行'}张数」。` :
        L.empty ? `还有 ${L.empty} 个空格子，可以再添加图片或改「${free.dir === 'cols' ? '每列' : '每行'}张数」。` : '';
      $('colWarn').textContent = freeWarn || (s < 1
        ? `拼接后尺寸太大（${L.W} × ${L.H}），浏览器画不下，下载时会整体等比缩小到 ${outW} × ${outH}。`
        : (mode === 'grid' && ui.fit.value === 'cover' ? '「填满格子」会裁掉图片超出格子的部分；要保留完整画面请选「完整显示」。' : ''));
    }

    // ---------- 自由拼图：拖动分隔线 / 拖动图片 / 滚轮缩放 ----------
    let drag = null, raf = 0;
    const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; update(); }); };
    function toLayout(e) {
      const r = overlay.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width * lastLayout.W, y: (e.clientY - r.top) / r.height * lastLayout.H, scale: lastLayout.W / r.width };
    }
    const cellAt = p => lastLayout.cells.find(c => p.x >= c.x && p.x < c.x + c.w && p.y >= c.y && p.y < c.y + c.h);
    function showTip(text, e) {
      const tip = overlay.querySelector('#colTip');
      if (!tip) return;
      const r = overlay.getBoundingClientRect(), z = view.zoom;
      tip.hidden = false; tip.textContent = text;
      tip.style.left = (e.clientX - r.left + 12) / z + 'px'; tip.style.top = (e.clientY - r.top + 12) / z + 'px';
    }
    function cellSizeText() {
      if (!drag || !lastLayout) return '';
      const { g, c, kind } = drag;
      const s = outputScale(lastLayout);
      const pick = lastLayout.cells.filter(x => x.g === g && (kind === 'group' || x.c === c || x.c === c + 1));
      const pick2 = kind === 'group' ? lastLayout.cells.filter(x => x.g === g + 1) : [];
      const fmt = x => `${Math.round(x.w * s)}×${Math.round(x.h * s)}`;
      if (kind === 'group') {
        const a = pick[0], b = pick2[0];
        const rows = free.dir !== 'cols';
        return rows ? `上 高${Math.round(a.h * s)} / 下 高${Math.round(b.h * s)} 像素` : `左 宽${Math.round(a.w * s)} / 右 宽${Math.round(b.w * s)} 像素`;
      }
      return pick.map(fmt).join(' | ') + ' 像素';
    }

    overlay.addEventListener('pointerdown', e => {
      if (mode !== 'free' || !lastLayout || e.button > 0) return;
      const p = toLayout(e);
      const h = e.target.closest('.collage-divider');
      if (h) {
        const g = +h.dataset.g, kind = h.dataset.kind;
        drag = { type: 'div', kind, g, c: kind === 'cell' ? +h.dataset.c : -1, el: h };
        h.classList.add('dragging');
      } else {
        const c = cellAt(p);
        if (!c || c.idx >= images.length || ui.freeFit.value !== 'cover') return;
        const it = lastLayout.items.find(x => x.i === c.idx);
        const im = images[c.idx];
        const v = views.get(im.id) || { fx: 0.5, fy: 0.5, z: 1 };
        // 记下当前真实取景中心（可能已经被边缘夹住）
        v.fx = (it.sx + it.sw / 2) / im.w; v.fy = (it.sy + it.sh / 2) / im.h;
        views.set(im.id, v);
        drag = { type: 'pan', id: im.id, im, start: p, fx: v.fx, fy: v.fy, k: it.k, sw: it.sw, sh: it.sh };
        overlay.classList.add('panning');
      }
      overlay.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    overlay.addEventListener('pointermove', e => {
      if (!drag) return;
      const p = toLayout(e);
      const L = lastLayout, o = options();
      if (drag.type === 'pan') {
        const im = drag.im, v = views.get(drag.id);
        const hx = drag.sw / 2 / im.w, hy = drag.sh / 2 / im.h;
        v.fx = clamp(drag.fx - (p.x - drag.start.x) / drag.k / im.w, hx, 1 - hx);
        v.fy = clamp(drag.fy - (p.y - drag.start.y) / drag.k / im.h, hy, 1 - hy);
        schedule();
        return;
      }
      const rows = free.dir !== 'cols';
      if (drag.kind === 'group') {
        const a = L.cells.find(x => x.g === drag.g), b = L.cells.find(x => x.g === drag.g + 1);
        const start = rows ? a.y : a.x, end = rows ? b.y + b.h : b.x + b.w;
        const pos = rows ? p.y : p.x;
        const span = end - start - o.gap;
        const S = free.groups[drag.g].f + free.groups[drag.g + 1].f;
        const t = clamp((pos - start - o.gap / 2) / span, 0, 1);
        const minT = Math.min(0.45, MIN_CELL / S);
        const fa = S * clamp(t, minT, 1 - minT);
        free.groups[drag.g].f = fa; free.groups[drag.g + 1].f = S - fa;
      } else {
        const g = free.groups[drag.g];
        const a = L.cells.find(x => x.g === drag.g && x.c === drag.c), b = L.cells.find(x => x.g === drag.g && x.c === drag.c + 1);
        const start = rows ? a.x : a.y, end = rows ? b.x + b.w : b.y + b.h;
        const pos = rows ? p.x : p.y;
        const span = end - start - o.gap;
        const S = g.cells[drag.c] + g.cells[drag.c + 1];
        const t = clamp((pos - start - o.gap / 2) / span, 0, 1);
        const minT = Math.min(0.45, MIN_CELL / S);
        const fa = S * clamp(t, minT, 1 - minT);
        g.cells[drag.c] = fa; g.cells[drag.c + 1] = S - fa;
      }
      update();
      // 拖动时只移动这一根线和相关的线，不重建把手（避免丢掉指针捕获）
      moveHandles(lastLayout);
      showTip(cellSizeText(), e);
    });

    function moveHandles(L) {
      const els = overlay.querySelectorAll('.collage-divider');
      if (els.length !== L.dividers.length) return;
      L.dividers.forEach((d, i) => {
        const el = els[i];
        el.style.left = (d.x / L.W * 100) + '%'; el.style.top = (d.y / L.H * 100) + '%';
        if (d.horiz) el.style.width = (d.len / L.W * 100) + '%'; else el.style.height = (d.len / L.H * 100) + '%';
      });
    }

    function endDrag() {
      if (!drag) return;
      drag = null;
      overlay.classList.remove('panning');
      update();
    }
    overlay.addEventListener('pointerup', endDrag);
    overlay.addEventListener('pointercancel', endDrag);

    overlay.addEventListener('dblclick', e => {
      const h = e.target.closest('.collage-divider');
      if (!h) return;
      const g = +h.dataset.g;
      if (h.dataset.kind === 'group') {
        const S = free.groups[g].f + free.groups[g + 1].f;
        free.groups[g].f = free.groups[g + 1].f = S / 2;
      } else {
        const c = +h.dataset.c, cells = free.groups[g].cells;
        const S = cells[c] + cells[c + 1];
        cells[c] = cells[c + 1] = S / 2;
      }
      update();
    });

    overlay.addEventListener('wheel', e => {
      if (e.ctrlKey || e.metaKey) return; // Ctrl+滚轮 = 放大整张
      if (mode !== 'free' || !lastLayout || ui.freeFit.value !== 'cover') return;
      const c = cellAt(toLayout(e));
      if (!c || c.idx >= images.length) return;
      e.preventDefault();
      const im = images[c.idx];
      const it = lastLayout.items.find(x => x.i === c.idx);
      const v = views.get(im.id) || { fx: 0.5, fy: 0.5, z: 1 };
      v.fx = (it.sx + it.sw / 2) / im.w; v.fy = (it.sy + it.sh / 2) / im.h;
      v.z = clamp((v.z || 1) * Math.exp(-e.deltaY * 0.0015), 1, 8);
      views.set(im.id, v);
      schedule();
    }, { passive: false });

    // ---------- 导出 ----------
    const dlBtn = $('colDownload');
    dlBtn.addEventListener('click', async () => {
      if (!images.length) return;
      const type = ui.format.value;
      const L = computeLayout(sizesWithViews(), options());
      const out = document.createElement('canvas');
      dlBtn.disabled = true;
      const old = dlBtn.textContent;
      dlBtn.textContent = '正在生成…';
      try {
        await new Promise(r => setTimeout(r, 30)); // 让按钮文字先刷新
        paint(out.getContext('2d'), L, outputScale(L), false, type);
        const blob = await new Promise((resolve, reject) => out.toBlob(
          b => b ? resolve(b) : reject(new Error('导出失败，图片可能太大，请减少图片或改小尺寸后再试')), type, 0.92));
        const tag = { free: 'free', h: 'horizontal', v: 'vertical', grid: 'grid' }[mode];
        saveBlob(blob, `collage_${tag}_${images.length}.${FORMATS[type]}`);
      } catch (err) {
        alert(err.message || '导出失败');
      } finally {
        out.width = out.height = 0;
        dlBtn.disabled = false;
        dlBtn.textContent = old;
      }
    });

    syncControls();
  }

  MODULES.find(m => m.id === 'image').tools.push({
    id: 'collage',
    name: '图片拼接',
    desc: '多张图片拼成一张：自由拼图（自定比例、拖动调整每格大小）、横向/纵向拼接或宫格',
    render
  });
})();
