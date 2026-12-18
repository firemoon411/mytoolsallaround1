/**
 * 图片处理 → 图片高清修复
 * 用 Real-ESRGAN（realesr-general-x4v3 / realesr-animevideov3）AI 超分辨率模型，
 * 在浏览器里本地把模糊、小图、压缩过的图片放大并修复细节，图片不会上传。
 * 模型（BSD-3）已转成 ONNX 放在 vendor/realesrgan/，由 vendor/onnxruntime-web 运行。
 *
 * 照片模型带一个 dn 输入（0~1）：在「弱降噪」和「强降噪」两套权重之间插值，
 * 对应界面上的「降噪强度」。模型固定放大 4 倍，2 倍 / 原尺寸由 4 倍结果缩小得到。
 */
(function () {
  const ORT_DIR = 'vendor/onnxruntime-web/';
  const MODELS = {
    photo: { url: 'vendor/realesrgan/realesr-general-x4v3-dn.onnx', bytes: 4876701, dn: true },
    anime: { url: 'vendor/realesrgan/realesr-animevideov3.onnx', bytes: 1247925, dn: false }
  };
  const CACHE_NAME = 'image-enhance-model-v1';
  const TILE_CPU = 128;        // 每块输入大小（像素），CPU
  const TILE_GPU = 256;        // 显卡
  const PAD = 12;              // 每块四周多取的像素，避免拼接缝
  const MAX_IN = 4e6;          // 输入最多 400 万像素
  const MAX_OUT = 50e6;        // 输出最多 5000 万像素

  const sessions = {};

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('运行库加载失败'));
      document.head.appendChild(s);
    });
  }

  async function fetchModel(m, onProgress) {
    const url = new URL(m.url, location.href).href;
    const cache = 'caches' in window ? await caches.open(CACHE_NAME).catch(() => null) : null;
    let res = cache && await cache.match(url);
    if (res) return new Uint8Array(await res.arrayBuffer());
    res = await fetch(url);
    if (!res.ok) throw new Error(`模型下载失败（${res.status}）`);
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      onProgress(Math.min(1, got / m.bytes));
    }
    const buf = new Uint8Array(got);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.length; }
    if (cache) cache.put(url, new Response(buf.slice())).catch(() => {});
    return buf;
  }

  // ---------- 运行方式：有显卡（WebGPU）就用显卡，快几十倍；否则用 CPU（WASM） ----------
  const GPU_WASM = { url: ORT_DIR + 'ort-wasm-simd-threaded.asyncify.wasm', bytes: 28747738 };
  let backendPromise = null;

  async function getBackend(onProgress) {
    if (!backendPromise) {
      backendPromise = (async () => {
        try {
          const adapter = navigator.gpu && await navigator.gpu.requestAdapter();
          if (adapter) {
            const ortGpu = await import(new URL(ORT_DIR + 'ort.webgpu.min.mjs', location.href).href);
            const ns = ortGpu.default && ortGpu.default.InferenceSession ? ortGpu.default : ortGpu;
            ns.env.wasm.wasmPaths = new URL(ORT_DIR, location.href).href;
            ns.env.wasm.numThreads = 1;
            ns.env.wasm.wasmBinary = (await fetchModel(GPU_WASM, onProgress)).buffer;
            return { ort: ns, gpu: true };
          }
        } catch (e) { console.warn('WebGPU 不可用，改用 CPU', e); }
        if (!window.ort) await loadScript(ORT_DIR + 'ort.wasm.min.js');
        ort.env.wasm.wasmPaths = new URL(ORT_DIR, location.href).href;
        ort.env.wasm.numThreads = self.crossOriginIsolated
          ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
        return { ort: window.ort, gpu: false };
      })();
      backendPromise.catch(() => { backendPromise = null; });
    }
    return backendPromise;
  }

  function getSession(kind, onProgress) {
    if (!sessions[kind]) {
      sessions[kind] = (async () => {
        let be = await getBackend(p => onProgress(p, '运行库'));
        const model = await fetchModel(MODELS[kind], p => onProgress(p, '模型'));
        if (be.gpu) {
          try {
            const session = await be.ort.InferenceSession.create(model, {
              executionProviders: ['webgpu'], graphOptimizationLevel: 'all'
            });
            return { session, ort: be.ort, gpu: true };
          } catch (e) {
            console.warn('WebGPU 建模失败，改用 CPU', e);
            backendPromise = null;
            if (!window.ort) await loadScript(ORT_DIR + 'ort.wasm.min.js');
            ort.env.wasm.wasmPaths = new URL(ORT_DIR, location.href).href;
            be = { ort: window.ort, gpu: false };
          }
        }
        const session = await be.ort.InferenceSession.create(model, {
          executionProviders: ['wasm'], graphOptimizationLevel: 'all'
        });
        return { session, ort: be.ort, gpu: false };
      })();
      sessions[kind].catch(() => { delete sessions[kind]; });
    }
    return sessions[kind];
  }

  const nextFrame = () => new Promise(r => setTimeout(r, 0));

  /**
   * 分块运行模型。src: 输入 canvas（W×H），out: 输出 canvas（W*scale × H*scale）
   * onTile(done, total) 每块完成后调用；返回 false 表示被取消
   */
  async function enhance(runner, src, out, opts, onTile, alive) {
    const { session, ort } = runner;
    const TILE = runner.gpu ? TILE_GPU : TILE_CPU;
    const W = src.width, H = src.height, scale = opts.scale;
    const sctx = src.getContext('2d', { willReadFrequently: true });
    const all = sctx.getImageData(0, 0, W, H).data;
    const octx = out.getContext('2d');
    octx.imageSmoothingQuality = 'high';
    const tmp = document.createElement('canvas');
    const tctx = tmp.getContext('2d');

    const tiles = [];
    for (let y = 0; y < H; y += TILE) for (let x = 0; x < W; x += TILE) tiles.push([x, y]);
    const dnTensor = opts.dn != null ? new ort.Tensor('float32', new Float32Array([opts.dn]), [1]) : null;

    for (let t = 0; t < tiles.length; t++) {
      if (!alive()) return false;
      const [tx, ty] = tiles[t];
      const cw = Math.min(TILE, W - tx), ch = Math.min(TILE, H - ty);
      const x0 = Math.max(0, tx - PAD), y0 = Math.max(0, ty - PAD);
      const x1 = Math.min(W, tx + cw + PAD), y1 = Math.min(H, ty + ch + PAD);
      const tw = x1 - x0, th = y1 - y0, n = tw * th;

      const input = new Float32Array(3 * n);
      for (let yy = 0, j = 0; yy < th; yy++) {
        let i = ((y0 + yy) * W + x0) * 4;
        for (let xx = 0; xx < tw; xx++, j++, i += 4) {
          input[j] = all[i] / 255;
          input[j + n] = all[i + 1] / 255;
          input[j + 2 * n] = all[i + 2] / 255;
        }
      }
      const feeds = { input: new ort.Tensor('float32', input, [1, 3, th, tw]) };
      if (dnTensor) feeds.dn = dnTensor;
      const res = await session.run(feeds);
      const o = res.output.data;
      res.output.dispose && res.output.dispose();

      // 只取中间部分（去掉多取的边）
      const ow = tw * 4, on = ow * th * 4;
      const ox = (tx - x0) * 4, oy = (ty - y0) * 4, rw = cw * 4, rh = ch * 4;
      const img = new ImageData(rw, rh);
      const d = img.data;
      for (let yy = 0, k = 0; yy < rh; yy++) {
        let j = (oy + yy) * ow + ox;
        for (let xx = 0; xx < rw; xx++, j++, k += 4) {
          d[k] = o[j] * 255 + 0.5;
          d[k + 1] = o[j + on] * 255 + 0.5;
          d[k + 2] = o[j + 2 * on] * 255 + 0.5;
          d[k + 3] = 255;
        }
      }
      if (scale === 4) {
        octx.putImageData(img, tx * 4, ty * 4);
      } else {
        tmp.width = rw; tmp.height = rh;
        tctx.putImageData(img, 0, 0);
        octx.drawImage(tmp, tx * scale, ty * scale, cw * scale, ch * scale);
      }
      onTile(t + 1, tiles.length);
      await nextFrame();
    }
    return true;
  }

  // 原图有透明部分时，把透明度按比例放大后贴回结果
  function restoreAlpha(src, out) {
    const W = src.width, H = src.height;
    const a = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
    let has = false;
    for (let i = 3; i < a.length; i += 4) if (a[i] < 255) { has = true; break; }
    if (!has) return false;
    const big = document.createElement('canvas');
    big.width = out.width; big.height = out.height;
    const bctx = big.getContext('2d', { willReadFrequently: true });
    bctx.imageSmoothingQuality = 'high';
    bctx.drawImage(src, 0, 0, out.width, out.height);
    const ba = bctx.getImageData(0, 0, out.width, out.height).data;
    const octx = out.getContext('2d', { willReadFrequently: true });
    const od = octx.getImageData(0, 0, out.width, out.height);
    for (let i = 3; i < ba.length; i += 4) od.data[i] = ba[i];
    octx.putImageData(od, 0, 0);
    return true;
  }

  function fmtTime(s) {
    s = Math.max(1, Math.round(s));
    return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  }

  function render(container) {
    container.innerHTML = `
      <div class="crop-tool enh-tool">
        <label class="crop-drop" id="enhDrop">
          <input type="file" accept="image/*" id="enhFile" hidden>
          <div class="crop-drop-icon">✨</div>
          <div><strong>点击选择图片</strong>，或把图片拖到这里</div>
          <div class="crop-hint">也可以直接 Ctrl+V 粘贴截图 · AI 在你的浏览器里本地放大修复，图片不会上传</div>
          <div class="crop-hint">适合模糊、尺寸小、压缩过的照片和动漫插画；首次使用需下载约 5 MB 模型（电脑支持显卡加速时另需约 29 MB 运行库），之后会缓存</div>
        </label>

        <div class="crop-work" id="enhWork" hidden>
          <div class="crop-toolbar">
            <span class="crop-label">图片类型</span>
            <div class="crop-ratios" id="enhKind">
              <button type="button" data-v="photo" class="active">照片</button>
              <button type="button" data-v="anime">动漫 / 插画</button>
            </div>
            <span class="crop-label">放大</span>
            <div class="crop-ratios" id="enhScale">
              <button type="button" data-v="4">4 倍</button>
              <button type="button" data-v="2">2 倍</button>
              <button type="button" data-v="1">原尺寸（只修复）</button>
            </div>
          </div>
          <div class="crop-toolbar">
            <label class="enh-dn" id="enhDnBox">
              <span class="crop-label">降噪强度</span>
              <input type="range" id="enhDn" min="0" max="100" step="5" value="50">
              <span id="enhDnVal">50</span>
            </label>
            <button type="button" class="crop-btn primary" id="enhRun">开始修复</button>
            <button type="button" class="crop-btn" id="enhStop" hidden>停止</button>
            <button type="button" class="crop-btn" id="enhChange">换一张图片</button>
          </div>
          <div class="enh-note" id="enhNote" hidden></div>

          <div class="crop-toolbar enh-view">
            <span class="crop-label">查看</span>
            <div class="crop-ratios" id="enhView">
              <button type="button" data-v="fit" class="active">适应窗口</button>
              <button type="button" data-v="zoom">放大对比（看细节）</button>
            </div>
            <span class="crop-hint enh-view-hint" id="enhViewHint" hidden>按住拖动可移动，左右两边同步</span>
          </div>

          <div class="crop-compare">
            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>原图</strong>
                <span class="crop-pane-meta" id="enhOrigInfo"></span>
              </div>
              <div class="crop-pane-body enh-body" id="enhOrigBody">
                <canvas id="enhOrig"></canvas>
              </div>
            </section>

            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>高清修复</strong>
                <span class="crop-pane-meta" id="enhInfo"></span>
              </div>
              <div class="crop-pane-body enh-body" id="enhOutBody">
                <canvas id="enhOut"></canvas>
                <div class="bgr-status enh-status" id="enhStatus" hidden>
                  <div id="enhStatusText"></div>
                  <div class="bgr-bar"><div id="enhBar"></div></div>
                </div>
              </div>
              <div class="crop-actions">
                <select id="enhFormat" aria-label="保存格式">
                  <option value="image/png">PNG（无损，保留透明）</option>
                  <option value="image/jpeg">JPG（体积小）</option>
                </select>
                <button type="button" class="crop-btn primary" id="enhDownload" disabled>下载结果</button>
              </div>
            </section>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('enhDrop'), fileInput = $('enhFile'), work = $('enhWork');
    const origCv = $('enhOrig'), outCv = $('enhOut');
    const origBody = $('enhOrigBody'), outBody = $('enhOutBody');
    const statusBox = $('enhStatus'), statusText = $('enhStatusText'), bar = $('enhBar');
    const runBtn = $('enhRun'), stopBtn = $('enhStop'), downloadBtn = $('enhDownload');
    const dnInput = $('enhDn');

    let src = null;          // 实际送进模型的输入 canvas
    let fileName = 'image';
    let kind = 'photo', scale = 4, view = 'fit';
    let done = null;         // 已完成时的设置，用来判断「设置改了」
    let job = 0, running = false;

    function setStatus(text, progress, isError) {
      statusBox.hidden = false;
      statusBox.classList.toggle('error', !!isError);
      statusText.textContent = text;
      bar.parentElement.hidden = progress == null;
      if (progress != null) bar.style.width = Math.round(progress * 100) + '%';
    }

    function setActive(group, v) {
      group.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.v === String(v)));
    }

    function settings() {
      return { kind, scale, dn: kind === 'photo' ? +dnInput.value / 100 : null };
    }

    function refreshRunBtn() {
      if (running) return;
      const s = settings();
      const same = done && done.kind === s.kind && done.scale === s.scale && done.dn === s.dn;
      runBtn.textContent = done ? (same ? '已修复' : '按新设置重新修复') : '开始修复';
      runBtn.disabled = !!same;
    }

    // ---------- 载入图片 ----------
    function loadFile(file) {
      if (!file || !file.type.startsWith('image/')) { alert('请选择图片文件'); return; }
      fileName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        job++; running = false;
        const W0 = img.naturalWidth, H0 = img.naturalHeight;
        const s = Math.min(1, Math.sqrt(MAX_IN / (W0 * H0)));
        const W = Math.max(1, Math.round(W0 * s)), H = Math.max(1, Math.round(H0 * s));
        src = document.createElement('canvas');
        src.width = W; src.height = H;
        const ctx = src.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, W, H);

        origCv.width = W; origCv.height = H;
        origCv.getContext('2d').drawImage(src, 0, 0);
        $('enhOrigInfo').textContent = `${W0} × ${H0} px`;

        const note = [];
        if (s < 1) note.push(`原图太大，已先缩小到 ${W} × ${H} 再修复（浏览器内存有限）。`);
        // 默认倍数：小图 4 倍，大图 2 倍
        scale = Math.max(W, H) <= 800 ? 4 : 2;
        setActive($('enhScale'), scale);
        $('enhNote').textContent = note.join(' ');
        $('enhNote').hidden = !note.length;

        drop.hidden = true; work.hidden = false;
        done = null;
        outCv.width = 1; outCv.height = 1;
        $('enhInfo').textContent = '';
        downloadBtn.disabled = true;
        applyView();
        run();
      };
      img.onerror = () => { URL.revokeObjectURL(url); alert('图片无法读取，请换一张试试'); };
      img.src = url;
    }

    function effectiveScale(sc) {
      // 输出太大时自动降低倍数
      while (sc > 1 && src.width * src.height * sc * sc > MAX_OUT) sc = sc === 4 ? 2 : 1;
      return sc;
    }

    async function run() {
      if (!src) return;
      const my = ++job;
      const st = settings();
      const sc = effectiveScale(st.scale);
      running = true;
      runBtn.disabled = true; runBtn.textContent = '修复中…';
      stopBtn.hidden = false;
      downloadBtn.disabled = true;
      const W = src.width * sc, H = src.height * sc;

      // 先放一张普通放大的图，修复好的部分逐块盖上去
      outCv.width = W; outCv.height = H;
      const octx = outCv.getContext('2d');
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(src, 0, 0, W, H);
      applyView();
      $('enhInfo').textContent = `${W} × ${H} px`;

      try {
        setStatus('正在加载 AI 模型…', 0);
        const runner = await getSession(st.kind, (p, what) => {
          if (my === job) setStatus(`正在下载 AI ${what}… ${Math.round(p * 100)}%（仅首次需要）`, p);
        });
        if (my !== job) return;
        setStatus('正在修复…', 0);
        $('enhInfo').textContent = `${W} × ${H} px · ${runner.gpu ? '显卡加速' : 'CPU 运算'}`;
        await nextFrame();
        const t0 = performance.now();
        const ok = await enhance(runner, src, outCv, { scale: sc, dn: st.dn }, (d, total) => {
          if (my !== job) return;
          const el = (performance.now() - t0) / 1000;
          const left = d < total ? `，预计还要 ${fmtTime(el / d * (total - d))}` : '';
          setStatus(`正在修复… ${Math.round(d / total * 100)}%${left}`, d / total);
        }, () => my === job);
        if (!ok || my !== job) return;
        restoreAlpha(src, outCv);
        statusBox.hidden = true;
        done = st;
        downloadBtn.disabled = false;
        if (sc !== st.scale) {
          $('enhNote').hidden = false;
          $('enhNote').textContent = `图片较大，${st.scale} 倍会超出浏览器能处理的尺寸，已自动改为 ${sc === 1 ? '原尺寸' : sc + ' 倍'}。`;
        }
      } catch (err) {
        if (my !== job) return;
        console.error(err);
        const local = location.protocol === 'file:'
          ? '（直接双击打开本地文件时无法加载模型，请用在线网址访问）' : '';
        setStatus(`处理失败：${err.message || err}${local}。请检查网络后重试。`, null, true);
      } finally {
        if (my === job) {
          running = false;
          stopBtn.hidden = true;
          refreshRunBtn();
        }
      }
    }

    function stop() {
      job++;
      running = false;
      stopBtn.hidden = true;
      setStatus('已停止。右边是只修复了一部分的图，可以改设置后重新修复。', null);
      done = null;
      refreshRunBtn();
    }

    // ---------- 查看：适应窗口 / 放大对比 ----------
    function applyView() {
      const zoom = view === 'zoom' && src;
      container.querySelector('.enh-tool').classList.toggle('enh-zoom', !!zoom);
      $('enhViewHint').hidden = !zoom;
      if (zoom) {
        // 两边都按结果的像素大小显示，原图被拉伸到同样大小，方便对比同一位置
        const w = outCv.width > 1 ? outCv.width : src.width * scale;
        const h = outCv.height > 1 ? outCv.height : src.height * scale;
        for (const cv of [origCv, outCv]) { cv.style.width = w + 'px'; cv.style.height = h + 'px'; }
        requestAnimationFrame(() => {
          // 默认看中间
          const b = outBody;
          b.scrollLeft = (b.scrollWidth - b.clientWidth) / 2;
          b.scrollTop = (b.scrollHeight - b.clientHeight) / 2;
          syncFrom(b);
        });
      } else {
        for (const cv of [origCv, outCv]) { cv.style.width = ''; cv.style.height = ''; }
      }
    }

    let syncing = false;
    function syncFrom(a) {
      if (syncing) return;
      syncing = true;
      const b = a === origBody ? outBody : origBody;
      b.scrollLeft = a.scrollLeft; b.scrollTop = a.scrollTop;
      requestAnimationFrame(() => { syncing = false; });
    }
    [origBody, outBody].forEach(body => {
      body.addEventListener('scroll', () => { if (view === 'zoom') syncFrom(body); });
      let drag = null;
      body.addEventListener('pointerdown', e => {
        if (view !== 'zoom' || e.button !== 0) return;
        drag = { x: e.clientX, y: e.clientY, l: body.scrollLeft, t: body.scrollTop };
        body.setPointerCapture(e.pointerId);
        body.classList.add('dragging');
      });
      body.addEventListener('pointermove', e => {
        if (!drag) return;
        body.scrollLeft = drag.l - (e.clientX - drag.x);
        body.scrollTop = drag.t - (e.clientY - drag.y);
      });
      const end = () => { drag = null; body.classList.remove('dragging'); };
      body.addEventListener('pointerup', end);
      body.addEventListener('pointercancel', end);
    });

    // ---------- 事件 ----------
    fileInput.addEventListener('change', () => loadFile(fileInput.files[0]));
    ['dragenter', 'dragover'].forEach(ev => container.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.add('over');
    }));
    ['dragleave', 'drop'].forEach(ev => container.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.remove('over');
    }));
    container.addEventListener('drop', e => loadFile(e.dataTransfer.files[0]));
    function onPaste(e) {
      if (!container.isConnected) { document.removeEventListener('paste', onPaste); job++; return; }
      const item = [...(e.clipboardData || {}).items || []].find(i => i.type.startsWith('image/'));
      if (item) loadFile(item.getAsFile());
    }
    document.addEventListener('paste', onPaste);

    $('enhChange').addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });
    $('enhKind').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      kind = b.dataset.v; setActive($('enhKind'), kind);
      $('enhDnBox').classList.toggle('off', kind !== 'photo');
      dnInput.disabled = kind !== 'photo';
      refreshRunBtn();
    });
    $('enhScale').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      scale = +b.dataset.v; setActive($('enhScale'), scale);
      refreshRunBtn();
    });
    dnInput.addEventListener('input', () => { $('enhDnVal').textContent = dnInput.value; refreshRunBtn(); });
    $('enhView').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      view = b.dataset.v; setActive($('enhView'), view);
      applyView();
    });
    runBtn.addEventListener('click', run);
    stopBtn.addEventListener('click', stop);

    downloadBtn.addEventListener('click', () => {
      if (!done) return;
      const type = $('enhFormat').value;
      let cv = outCv;
      if (type === 'image/jpeg') {
        cv = document.createElement('canvas');
        cv.width = outCv.width; cv.height = outCv.height;
        const c = cv.getContext('2d');
        c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
        c.drawImage(outCv, 0, 0);
      }
      downloadBtn.disabled = true;
      cv.toBlob(blob => {
        downloadBtn.disabled = false;
        if (!blob) { alert('导出失败，请换一种格式试试'); return; }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${fileName}_hd.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }, type, 0.95);
    });
  }

  MODULES.find(m => m.id === 'image').tools.push({
    id: 'enhance',
    name: '图片高清修复',
    desc: 'AI 放大 2 倍 / 4 倍，修复模糊、噪点和压缩痕迹，照片和动漫插画都能用',
    render
  });
})();
