/* VideoMerger — 병합 엔진 (100% 클라이언트 사이드, 서버 업로드 0)
 *
 * 1) FFmpeg.wasm (single-thread @ffmpeg/core, SharedArrayBuffer 불필요)
 *    - GitHub Pages 처럼 COOP/COEP 헤더가 없는 환경과 iOS/iPadOS Safari 단독 PWA용
 *    - CDN(jsDelivr → unpkg 폴백)에서 버전 고정 파일을 받아 blob URL로 로드
 *    - 패스스루(무손실): -f concat -safe 0 -c copy -movflags +faststart
 *    - 재인코딩: 해상도 프리셋 + aspect-fit 패딩, 30fps, libx264 ultrafast/crf23 + aac + faststart
 * 2) Canvas + MediaRecorder 폴백 (FFmpeg 엔진을 불러오지 못했거나 실행할 수 없을 때)
 */
(function () {
  'use strict';

  const FFMPEG_VER = '0.12.15';
  const CORE_VER = '0.12.10';
  const CDN_BASES = ['https://cdn.jsdelivr.net/npm', 'https://unpkg.com'];
  const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'ts', 'mts', 'm2ts', '3gp', 'mpg', 'mpeg', 'wmv', 'flv'];

  class PassthroughIncompatibleError extends Error {
    constructor(reason) {
      super(reason);
      this.name = 'PassthroughIncompatibleError';
    }
  }

  /* ----------------------------- 공용 유틸 ----------------------------- */

  function bytesToMB(n) {
    return n / (1024 * 1024);
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function guessExt(name) {
    const m = /\.([A-Za-z0-9]{2,5})(?:$|\?)/.exec(String(name || ''));
    const ext = m ? m[1].toLowerCase() : '';
    return VIDEO_EXTS.indexOf(ext) >= 0 ? ext : 'mp4';
  }

  function inputName(i, item) {
    const source = (item && (item.title || (item.file && item.file.name))) || '';
    return `in${i}.${guessExt(source)}`;
  }

  /** 스트리밍 다운로드 + 진행률 콜백 (받은 바이트 누적) */
  async function fetchWithProgress(url, onChunk) {
    let resp;
    try {
      resp = await fetch(url, { mode: 'cors', credentials: 'omit' });
    } catch (e) {
      throw new Error(`네트워크 오류: ${url}`);
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${url}`);
    const lenHeader = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
    if (!resp.body || typeof resp.body.getReader !== 'function') {
      const buf = await resp.arrayBuffer();
      if (onChunk) onChunk(buf.byteLength, lenHeader || buf.byteLength);
      return new Blob([buf]);
    }
    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        if (onChunk) onChunk(value.byteLength, lenHeader);
      }
    }
    return new Blob(chunks);
  }

  function parseFFmpegTime(msg) {
    const m = /time=\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(msg || '');
    if (!m) return null;
    return (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]);
  }

  async function execCollect(ffmpeg, args, onLog) {
    const logs = [];
    const handler = ({ message }) => {
      const msg = message || '';
      logs.push(msg);
      if (logs.length > 400) logs.shift();
      if (onLog) onLog(msg);
    };
    ffmpeg.on('log', handler);
    try {
      const code = await ffmpeg.exec(args);
      return { code: typeof code === 'number' ? code : 0, logs };
    } finally {
      try { ffmpeg.off('log', handler); } catch (_) {}
    }
  }

  /** ffmpeg -i 로그 파싱 (ffprobe 대용) */
  function parseProbe(text) {
    const info = { duration: 0, video: null, audio: null };
    const dm = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
    if (dm) info.duration = (+dm[1]) * 3600 + (+dm[2]) * 60 + parseFloat(dm[3]);

    const videoLine = (/Stream #\d+:\d+[^\n]*?:\s*Video:\s*[^\n]*/.exec(text) || [])[0];
    if (videoLine) {
      const cm = /Video:\s*([A-Za-z0-9_]+)/.exec(videoLine);
      const dmm = /(\d{2,5})x(\d{2,5})(?=[\s,\[])/.exec(videoLine);
      const pm = /Video:\s*[A-Za-z0-9_]+(?:\s*\([^)]*\))*,\s*([A-Za-z0-9_]+)/.exec(videoLine);
      info.video = {
        codec: cm ? cm[1].toLowerCase() : '',
        width: dmm ? +dmm[1] : 0,
        height: dmm ? +dmm[2] : 0,
        pixFmt: pm ? pm[1] : '',
        rotation: 0,
      };
    }
    const rot = /rotation of (-?\d+(?:\.\d+)?) degrees/.exec(text);
    if (rot && info.video) {
      let r = Math.round(parseFloat(rot[1])) % 360;
      if (r < 0) r += 360;
      info.video.rotation = r;
    }
    const audioLine = (/Stream #\d+:\d+[^\n]*?:\s*Audio:\s*[^\n]*/.exec(text) || [])[0];
    if (audioLine) {
      const am = /Audio:\s*([A-Za-z0-9_]+)/.exec(audioLine);
      info.audio = { codec: am ? am[1].toLowerCase() : '' };
    }
    return info;
  }

  function displayDims(video) {
    if (!video) return '0×0';
    if (video.rotation === 90 || video.rotation === 270) return `${video.height}×${video.width}`;
    return `${video.width}×${video.height}`;
  }

  /** 패스스루(코덱 복사) 적합성 검사 — Swift 원본처럼 코덱/해상도 불일치면 사유 문자열 반환 */
  function passthroughReason(probes) {
    const first = probes[0];
    if (!first || !first.video) return null; // 비디오 트랙 없음은 상위에서 오류 처리
    for (let i = 1; i < probes.length; i++) {
      const b = probes[i];
      if (!b.video) return null;
      if (first.video.codec !== b.video.codec) {
        return `비디오 코덱이 다릅니다 (${first.video.codec} / ${b.video.codec})`;
      }
      if (first.video.width !== b.video.width || first.video.height !== b.video.height) {
        return `해상도가 다릅니다 (${displayDims(first.video)} / ${displayDims(b.video)})`;
      }
      if (first.video.rotation !== b.video.rotation) {
        return '회전 방향이 다릅니다';
      }
      if (first.video.pixFmt && b.video.pixFmt && first.video.pixFmt !== b.video.pixFmt) {
        return `픽셀 형식이 다릅니다 (${first.video.pixFmt} / ${b.video.pixFmt})`;
      }
      if (!!first.audio !== !!b.audio) {
        return '한쪽 영상에만 소리 트랙이 있습니다';
      }
      if (first.audio && b.audio && first.audio.codec !== b.audio.codec) {
        return `오디오 코덱이 다릅니다 (${first.audio.codec} / ${b.audio.codec})`;
      }
    }
    return '';
  }

  /* ----------------------------- FFmpeg 엔진 ----------------------------- */

  /**
   * @ffmpeg/ffmpeg 0.12.15 UMD 로더는 classWorkerURL을 모듈 워커(type:'module')로 띄우는데
   * 모듈 워커에서는 importScripts가 막혀 있어 CDN + blob coreURL 조합이 실패한다.
   * 그래서 같은 패키지의 워커 청크(814.ffmpeg.js, classic worker)를 blob 워커로 직접 띄우고
   * 그 워커 프로토콜(LOAD/EXEC/WRITE_FILE/READ_FILE/DELETE_FILE/LOG)과만 통신한다.
   */
  class MiniFFmpeg {
    constructor(workerSource) {
      this.workerSource = workerSource;
      this.worker = null;
      this.workerUrl = null;
      this.isLoaded = false;
      this.nextId = 1;
      this.pending = new Map();
      this.logListeners = new Set();
    }

    on(event, callback) {
      if (event === 'log') this.logListeners.add(callback);
    }

    off(event, callback) {
      if (event === 'log') this.logListeners.delete(callback);
    }

    _emitLog(data) {
      let message = data;
      if (data && typeof data === 'object') {
        // @ffmpeg/core 0.12.10은 setLogger로 {type, message} 객체를 넘겨준다
        message = data.message != null ? data.message : '';
      }
      message = message == null ? '' : String(message);
      for (const cb of Array.from(this.logListeners)) {
        try { cb({ message }); } catch (_) {}
      }
    }

    _request(type, data) {
      const id = this.nextId++;
      return new Promise((resolve, reject) => {
        if (!this.worker) {
          reject(new Error('FFmpeg 워커가 실행 중이 아닙니다.'));
          return;
        }
        this.pending.set(id, { resolve, reject });
        this.worker.postMessage({ id, type, data });
      });
    }

    async load({ coreURL, wasmURL }) {
      this.workerUrl = URL.createObjectURL(new Blob([this.workerSource], { type: 'text/javascript' }));
      this.worker = new Worker(this.workerUrl);
      this.worker.onmessage = (ev) => {
        const msg = ev.data || {};
        if (msg.type === 'LOG') {
          this._emitLog(msg.data);
          return;
        }
        if (msg.type === 'PROGRESS') return;
        if (msg.id == null) return;
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.type === 'ERROR') p.reject(new Error(String(msg.data)));
        else p.resolve(msg.data);
      };
      this.worker.onerror = (ev) => {
        const err = new Error((ev && ev.message) || 'FFmpeg 워커 오류');
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
      };
      await this._request('LOAD', { coreURL, wasmURL });
      this.isLoaded = true;
    }

    writeFile(path, data) {
      return this._request('WRITE_FILE', { path, data });
    }

    async readFile(path) {
      const data = await this._request('READ_FILE', { path });
      if (data instanceof Uint8Array) return data;
      if (data && data.buffer) return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength || data.length);
      return new Uint8Array(data || []);
    }

    deleteFile(path) {
      return this._request('DELETE_FILE', { path });
    }

    exec(args) {
      return this._request('EXEC', { args, timeout: -1 });
    }

    terminate() {
      this.isLoaded = false;
      try {
        if (this.worker) this.worker.terminate();
      } catch (_) {}
      this.worker = null;
      try {
        if (this.workerUrl) URL.revokeObjectURL(this.workerUrl);
      } catch (_) {}
      this.workerUrl = null;
      for (const p of this.pending.values()) {
        try { p.reject(new Error('FFmpeg 워커가 종료되었습니다.')); } catch (_) {}
      }
      this.pending.clear();
    }
  }

  class FFmpegEngine {
    constructor() {
      this.ffmpeg = null;
      this.loadPromise = null;
      this.blobUrls = [];
      this.loadedFrom = null;
    }

    isReady() {
      return !!(this.ffmpeg && this.ffmpeg.isLoaded);
    }

    /** FFmpeg.wasm 로드 (최초 1회, 이후 재사용). onLoad({phase, loaded, total, host, message}) */
    async ensureLoaded(onLoad) {
      if (this.isReady()) return this.ffmpeg;
      if (!this.loadPromise) {
        this.loadPromise = this._load(onLoad).catch((err) => {
          this.loadPromise = null;
          throw err;
        });
      }
      return this.loadPromise;
    }

    async _load(onLoad) {
      let lastErr = null;
      for (const base of CDN_BASES) {
        const attemptUrls = [];
        const notify = (info) => {
          if (onLoad) {
            try { onLoad(info); } catch (_) {}
          }
        };
        try {
          const url = {
            worker: `${base}/@ffmpeg/ffmpeg@${FFMPEG_VER}/dist/umd/814.ffmpeg.js`,
            core: `${base}/@ffmpeg/core@${CORE_VER}/dist/umd/ffmpeg-core.js`,
            wasm: `${base}/@ffmpeg/core@${CORE_VER}/dist/umd/ffmpeg-core.wasm`,
          };
          const host = (() => { try { return new URL(base).host; } catch (_) { return base; } })();

          // 고정 버전 파일 3개의 실제 바이트 합 (814.ffmpeg.js 3,177 + ffmpeg-core.js 112,059 + ffmpeg-core.wasm 32,232,419)
          // content-length는 gzip/br 압축 전송 시 실제와 다를 수 있어 이 값을 기준으로 진행률을 계산한다.
          const EXPECTED_TOTAL = 32347655;
          let loaded = 0;
          const total = EXPECTED_TOTAL;
          notify({ phase: 'download', host, loaded, total });
          const onChunk = (received) => {
            loaded += received;
            notify({ phase: 'download', host, loaded, total: Math.max(total, loaded) });
          };

          const workerText = await (await fetchWithProgress(url.worker, onChunk)).text();
          const coreBlob = await fetchWithProgress(url.core, onChunk);
          const wasmBlob = await fetchWithProgress(url.wasm, onChunk);

          const coreURL = URL.createObjectURL(new Blob([coreBlob], { type: 'text/javascript' }));
          const wasmURL = URL.createObjectURL(new Blob([wasmBlob], { type: 'application/wasm' }));
          attemptUrls.push(coreURL, wasmURL);

          notify({ phase: 'init', host, loaded, total });
          const ffmpeg = new MiniFFmpeg(workerText);
          let timer;
          try {
            await Promise.race([
              ffmpeg.load({ coreURL, wasmURL }),
              new Promise((_, rej) => {
                timer = setTimeout(() => rej(new Error('FFmpeg 초기화 시간 초과')), 90000);
              }),
            ]);
          } catch (e) {
            try { ffmpeg.terminate(); } catch (_) {}
            throw e;
          } finally {
            clearTimeout(timer);
          }
          this.blobUrls = attemptUrls;
          this.ffmpeg = ffmpeg;
          this.loadedFrom = base;
          notify({ phase: 'ready', host, loaded, total });
          return;
        } catch (err) {
          lastErr = err;
          console.warn('[VM] FFmpeg CDN 로드 실패:', base, err);
          for (const u of attemptUrls) {
            try { URL.revokeObjectURL(u); } catch (_) {}
          }
        }
      }
      throw new Error(
        'FFmpeg 엔진을 불러오지 못했습니다. 인터넷 연결을 확인하거나 잠시 후 다시 시도해 주세요.' +
          (lastErr && lastErr.message ? ` (${lastErr.message})` : '')
      );
    }

    /** 엔진 상태 초기화 (워커가 죽었을 때 다음 병합에서 새로 로드) */
    reset() {
      try {
        if (this.ffmpeg) this.ffmpeg.terminate();
      } catch (_) {}
      this.ffmpeg = null;
      this.loadPromise = null;
      // blobUrls는 다음 로드 때 교체됨 (로드 중 URL이 사라지지 않게 여기서 해제하지 않음)
    }

    async _writeInputs(ffmpeg, items, written) {
      const names = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item || !item.file) throw new Error(`원본 파일이 연결되지 않았습니다: ${item ? item.title : '?'}`);
        const name = inputName(i, item);
        const buf = new Uint8Array(await item.file.arrayBuffer());
        await ffmpeg.writeFile(name, buf);
        names.push(name);
        written.push(name);
      }
      return names;
    }

    async _probe(ffmpeg, name) {
      const { logs } = await execCollect(ffmpeg, ['-hide_banner', '-i', name]);
      return parseProbe(logs.join('\n'));
    }

    async _cleanup(ffmpeg, names) {
      for (const n of names) {
        try { await ffmpeg.deleteFile(n); } catch (_) {}
      }
    }

    /* ---------- 패스스루 (무손실 복사) ---------- */

    async mergePassthrough(items, onUpdate) {
      const ffmpeg = await this.ensureLoaded();
      const totalSourceMB = items.reduce((s, it) => s + (it.fileSizeMB || 0), 0);
      const written = [];
      const outName = 'out_passthrough.mp4';
      let stage = 'write';
      try {
        onUpdate({ modeLabel: '패스스루', progress: 0.01, processedMB: 0, estimatedTotalMB: totalSourceMB, estimatedRemainingSeconds: null });

        const names = await this._writeInputs(ffmpeg, items, written);
        onUpdate({ progress: 0.06 });

        stage = 'probe';
        const probes = [];
        for (let i = 0; i < names.length; i++) {
          const p = await this._probe(ffmpeg, names[i]);
          if (!p.video) throw new Error(`비디오 트랙을 읽을 수 없습니다: ${items[i].title}`);
          probes.push(p);
          onUpdate({ progress: 0.06 + 0.05 * ((i + 1) / names.length) });
        }

        const reason = passthroughReason(probes);
        if (reason) throw new PassthroughIncompatibleError(reason);

        let totalDur = probes.reduce((s, p) => s + (p.duration || 0), 0);
        if (!totalDur) totalDur = items.reduce((s, it) => s + (it.duration || 0), 0);

        stage = 'concat';
        const listText = names.map((n) => `file '${n}'`).join('\n') + '\n';
        await ffmpeg.writeFile('concat_list.txt', new TextEncoder().encode(listText));
        written.push('concat_list.txt');

        onUpdate({ progress: 0.12, modeLabel: '패스스루(무손실)' });
        let maxRatio = 0;
        const { code, logs } = await execCollect(
          ffmpeg,
          ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', 'concat_list.txt', '-c', 'copy', '-movflags', '+faststart', outName],
          (msg) => {
            const t = parseFFmpegTime(msg);
            if (t != null && totalDur > 0) {
              maxRatio = Math.max(maxRatio, Math.min(1, t / totalDur));
              const p = Math.min(0.97, 0.12 + maxRatio * 0.84);
              onUpdate({ progress: p, processedMB: totalSourceMB * maxRatio, estimatedTotalMB: totalSourceMB, modeLabel: '패스스루(무손실)' });
            }
          }
        );
        if (code !== 0) {
          const tail = logs.slice(-4).join('\n');
          throw new Error(`패스스루 병합이 실패했습니다 (종료 코드 ${code}).${tail ? '\n' + tail : ''}`);
        }

        stage = 'read';
        const data = await ffmpeg.readFile(outName);
        if (!data || !data.byteLength) throw new Error('패스스루 병합 결과 파일이 비어 있습니다.');
        const blob = new Blob([data], { type: 'video/mp4' });
        const finalMB = bytesToMB(blob.size);
        onUpdate({
          progress: 1,
          processedMB: finalMB,
          estimatedTotalMB: Math.max(totalSourceMB, finalMB),
          estimatedRemainingSeconds: 0,
          modeLabel: '패스스루(무손실)',
        });
        return { blob, ext: 'mp4' };
      } catch (err) {
        if (err && err.name === 'PassthroughIncompatibleError') throw err;
        // ffmpeg 워커가 죽은 경우를 대비해 엔진 상태 초기화
        if (!(err && /비디오 트랙을 읽을 수 없습니다/.test(err.message || ''))) this.reset();
        throw err;
      } finally {
        try { await this._cleanup(ffmpeg, written.concat([outName])); } catch (_) {}
      }
    }

    /* ---------- 재인코딩 합치기 ---------- */

    async mergeReencode(items, preset, estimatedTotalMB, onUpdate) {
      const ffmpeg = await this.ensureLoaded();
      const W = preset.w;
      const H = preset.h;
      const FPS = 30;
      const written = [];
      const outName = 'out_reencode.mp4';
      try {
        onUpdate({ modeLabel: '재인코딩 합치기', progress: 0.01, processedMB: 0, estimatedTotalMB, estimatedRemainingSeconds: null });
        const names = await this._writeInputs(ffmpeg, items, written);
        onUpdate({ progress: 0.08 });

        const probes = [];
        for (let i = 0; i < names.length; i++) {
          const p = await this._probe(ffmpeg, names[i]);
          if (!p.video) throw new Error(`비디오 트랙을 읽을 수 없습니다: ${items[i].title}`);
          probes.push(p);
          onUpdate({ progress: 0.08 + 0.04 * ((i + 1) / names.length) });
        }

        const durOf = (it, p) => (p.duration > 0 ? p.duration : it.duration > 0 ? it.duration : 0);
        const totalDur = items.reduce((s, it, i) => s + durOf(it, probes[i]), 0) || items.reduce((s, it) => s + (it.duration || 0), 0) || 1;
        const anyAudio = probes.some((p) => p.audio);

        const filter = [];
        const concatParts = [];
        for (let i = 0; i < items.length; i++) {
          filter.push(
            `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2,` +
              `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${FPS},format=yuv420p[v${i}]`
          );
          if (anyAudio) {
            if (probes[i].audio) {
              filter.push(`[${i}:a]aresample=48000:async=1,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`);
            } else {
              const d = Math.max(0.1, durOf(items[i], probes[i]) || 1);
              filter.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${d.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`);
            }
            concatParts.push(`[v${i}][a${i}]`);
          } else {
            concatParts.push(`[v${i}]`);
          }
        }
        if (anyAudio) filter.push(`${concatParts.join('')}concat=n=${items.length}:v=1:a=1[vout][aout]`);
        else filter.push(`${concatParts.join('')}concat=n=${items.length}:v=1:a=0[vout]`);

        const args = ['-hide_banner', '-y'];
        for (const n of names) args.push('-i', n);
        args.push('-filter_complex', filter.join(';'), '-map', '[vout]');
        if (anyAudio) args.push('-map', '[aout]');
        args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-r', String(FPS));
        if (anyAudio) args.push('-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2');
        else args.push('-an');
        args.push('-movflags', '+faststart', outName);

        let maxRatio = 0;
        const { code, logs } = await execCollect(ffmpeg, args, (msg) => {
          const t = parseFFmpegTime(msg);
          if (t != null) {
            maxRatio = Math.max(maxRatio, Math.min(1, t / totalDur));
            const p = Math.min(0.98, 0.12 + maxRatio * 0.86);
            onUpdate({
              progress: p,
              processedMB: estimatedTotalMB * Math.max(maxRatio, (p - 0.12) / 0.86),
              estimatedTotalMB,
              modeLabel: '재인코딩 합치기',
            });
          }
        });
        if (code !== 0) {
          // ffmpeg 로그에서 실제 원인 줄 추출
          const errLines = logs.filter((l) => /error|invalid|unable|failed|not found|no such/i.test(l)).slice(-3);
          const tail = (errLines.length ? errLines : logs.slice(-3)).join('\n');
          throw new Error(`재인코딩 병합이 실패했습니다 (종료 코드 ${code}).${tail ? '\n' + tail : ''}`);
        }

        const data = await ffmpeg.readFile(outName);
        if (!data || !data.byteLength) throw new Error('재인코딩 병합 결과 파일이 비어 있습니다.');
        const blob = new Blob([data], { type: 'video/mp4' });
        const finalMB = bytesToMB(blob.size);
        onUpdate({
          progress: 1,
          processedMB: finalMB,
          estimatedTotalMB: Math.max(estimatedTotalMB, finalMB),
          estimatedRemainingSeconds: 0,
          modeLabel: '재인코딩 합치기',
        });
        return { blob, ext: 'mp4' };
      } catch (err) {
        if (!(err && /비디오 트랙을 읽을 수 없습니다/.test(err.message || ''))) this.reset();
        throw err;
      } finally {
        try { await this._cleanup(ffmpeg, written.concat([outName])); } catch (_) {}
      }
    }
  }

  /* ----------------------- Canvas + MediaRecorder 폴백 ----------------------- */

  function pickRecorderMime() {
    if (typeof window.MediaRecorder === 'undefined') return null;
    const candidates = [
      { mime: 'video/mp4;codecs="avc1.42E01E,mp4a.40.2"', ext: 'mp4' },
      { mime: 'video/mp4;codecs=avc1', ext: 'mp4' },
      { mime: 'video/mp4', ext: 'mp4' },
      { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' },
      { mime: 'video/webm;codecs=vp8,opus', ext: 'webm' },
      { mime: 'video/webm', ext: 'webm' },
    ];
    for (const c of candidates) {
      try {
        if (window.MediaRecorder.isTypeSupported(c.mime)) return c;
      } catch (_) {}
    }
    return null;
  }

  function waitEvent(target, name, timeoutMs) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = timeoutMs
        ? setTimeout(() => {
            if (done) return;
            done = true;
            target.removeEventListener(name, onEv);
            reject(new Error(`${name} 이벤트 시간 초과`));
          }, timeoutMs)
        : null;
      const onEv = (e) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        target.removeEventListener(name, onEv);
        resolve(e);
      };
      target.addEventListener(name, onEv);
    });
  }

  /**
   * FFmpeg 없이 Canvas + MediaRecorder로 실시간 재인코딩 병합 (폴백)
   * - 해상도 프리셋 크기 캔버스에 aspect-fit(레터박스/필러박스)로 순서대로 그림
   * - 오디오는 WebAudio로 MediaStreamDestination에 합쳐 녹음
   * - 실시간 재생이므로 영상 길이만큼 시간이 걸림 (탭을 열어 두어야 함)
   */
  async function mergeWithCanvasRecorder(items, preset, estimatedTotalMB, onUpdate) {
    const pick = pickRecorderMime();
    if (!pick) throw new Error('이 브라우저는 MediaRecorder를 지원하지 않습니다.');
    if (typeof HTMLCanvasElement === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
      throw new Error('이 브라우저는 캔버스 녹화(captureStream)를 지원하지 않습니다.');
    }

    const W = preset.w;
    const H = preset.h;
    const fps = 30;
    const totalDur = items.reduce((s, it) => s + (it.duration || 0), 0) || 1;

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const stream = canvas.captureStream(fps);

    let audioCtx = null;
    let dest = null;
    let silenceOsc = null;
    let silenceGain = null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        audioCtx = new AC();
        if (audioCtx.state === 'suspended') {
          try { await audioCtx.resume(); } catch (_) {}
        }
        dest = audioCtx.createMediaStreamDestination();
        // 소리가 없는 클립 구간에도 무음 오디오가 끊기지 않도록 0 게인 오실레이터 연결
        silenceOsc = audioCtx.createOscillator();
        silenceGain = audioCtx.createGain();
        silenceGain.gain.value = 0;
        silenceOsc.connect(silenceGain);
        silenceGain.connect(dest);
        silenceOsc.start();
        for (const t of dest.stream.getAudioTracks()) stream.addTrack(t);
      }
    } catch (err) {
      console.warn('[VM] WebAudio 초기화 실패 — 무음 영상으로 진행', err);
      audioCtx = null;
      dest = null;
    }

    const recorder = new MediaRecorder(stream, {
      mimeType: pick.mime,
      videoBitsPerSecond: preset.bitrate || 4000000,
      audioBitsPerSecond: 128000,
    });
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size) chunks.push(e.data);
    };
    const stopped = new Promise((resolve) => {
      recorder.onstop = () => resolve();
    });

    const cleanupTracks = () => {
      try { stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      try { if (silenceOsc) silenceOsc.stop(); } catch (_) {}
      try { if (audioCtx) audioCtx.close(); } catch (_) {}
    };

    onUpdate({ modeLabel: '브라우저 내장 인코더', progress: 0.02, processedMB: 0, estimatedTotalMB, estimatedRemainingSeconds: null });

    recorder.start(1000);
    let elapsedBase = 0;
    try {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const url = URL.createObjectURL(item.file);
        const video = document.createElement('video');
        video.src = url;
        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.preload = 'auto';
        video.volume = 1;
        try {
          await waitEvent(video, 'loadedmetadata', 15000);
        } catch (err) {
          URL.revokeObjectURL(url);
          throw new Error(`영상을 열 수 없습니다: ${item.title}`);
        }

        let source = null;
        if (audioCtx && dest) {
          try {
            source = audioCtx.createMediaElementSource(video);
            source.connect(dest);
          } catch (_) {
            source = null;
          }
        }

        try {
          video.currentTime = 0;
          await video.play();
        } catch (err) {
          URL.revokeObjectURL(url);
          throw new Error('브라우저가 재생을 막았습니다. 합치기 버튼을 다시 눌러 주세요.');
        }

        const clipDur = video.duration && isFinite(video.duration) ? video.duration : item.duration || 0;
        await new Promise((resolve) => {
          let raf = 0;
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            cancelAnimationFrame(raf);
            resolve();
          };
          const draw = () => {
            if (finished) return;
            const vw = video.videoWidth;
            const vh = video.videoHeight;
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, W, H);
            if (vw && vh) {
              const scale = Math.min(W / vw, H / vh);
              const dw = Math.min(W, Math.round(vw * scale));
              const dh = Math.min(H, Math.round(vh * scale));
              ctx.drawImage(video, Math.round((W - dw) / 2), Math.round((H - dh) / 2), dw, dh);
            }
            const t = elapsedBase + Math.min(clipDur || video.currentTime, video.currentTime);
            const ratio = Math.min(1, t / totalDur);
            onUpdate({
              progress: Math.min(0.98, 0.02 + ratio * 0.95),
              processedMB: estimatedTotalMB * ratio,
              estimatedTotalMB,
              modeLabel: '브라우저 내장 인코더',
            });
            if (!video.ended) raf = requestAnimationFrame(draw);
            else finish();
          };
          video.addEventListener('ended', finish, { once: true });
          raf = requestAnimationFrame(draw);
        });

        elapsedBase += clipDur || item.duration || 0;
        try { video.pause(); } catch (_) {}
        if (source) {
          try { source.disconnect(); } catch (_) {}
        }
        try { video.removeAttribute('src'); video.load(); } catch (_) {}
        URL.revokeObjectURL(url);
      }

      // 마지막 프레임이 녹화에 조금 더 반영되도록 잠깐 대기
      await sleep(250);
      recorder.stop();
      await stopped;
    } catch (err) {
      try { if (recorder.state !== 'inactive') recorder.stop(); } catch (_) {}
      cleanupTracks();
      throw err;
    }
    cleanupTracks();

    const mimeType = pick.mime.split(';')[0];
    const blob = new Blob(chunks, { type: mimeType });
    if (!blob.size) throw new Error('브라우저 내장 인코더 결과가 비어 있습니다.');
    const finalMB = bytesToMB(blob.size);
    onUpdate({
      progress: 1,
      processedMB: finalMB,
      estimatedTotalMB: Math.max(estimatedTotalMB, finalMB),
      estimatedRemainingSeconds: 0,
      modeLabel: '브라우저 내장 인코더',
    });
    return { blob, ext: pick.ext };
  }

  window.VMMerger = {
    FFMPEG_VER,
    CORE_VER,
    PassthroughIncompatibleError,
    engine: new FFmpegEngine(),
    mergeWithCanvasRecorder,
    pickRecorderMime,
    parseProbe,
    passthroughReason,
  };
})();
