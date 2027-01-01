(() => {
  const isAndroid = /Android/i.test(navigator.userAgent);
  const state = {
    localScan: false,
    folders: [],
    browserEntries: [],
    demo: false,
    groups: [],
    selected: new Set(),
    keepers: new Map(),
    activePath: "",
    scanning: false,
    paused: false,
    abort: null,
    result: null,
  };

  const $ = (id) => document.getElementById(id);
  const folderList = $("folderList");
  const groupList = $("groupList");

  function formatBytes(bytes) {
    if (!bytes) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
  }

  function formatDate(ms) {
    if (!ms) return "-";
    return new Date(ms).toLocaleString("ko-KR");
  }

  function options() {
    return {
      recursive: $("optRecursive").checked,
      includeHidden: $("optHidden").checked,
      includeEmpty: $("optEmpty").checked,
      minSize: Number($("optMinSize").value) || 0,
      type: $("optType").value,
    };
  }

  function setProgress(visible, text, ratio) {
    $("progressBox").hidden = !visible;
    $("progressText").textContent = text || "";
    $("progressBar").style.width = `${Math.max(0, Math.min(100, (ratio || 0) * 100))}%`;
  }

  function renderFolders() {
    folderList.innerHTML = "";
    const items = state.demo
      ? [{ label: "샘플 데이터", demo: true }]
      : state.folders.map((folder) => ({ label: folder.label, id: folder.id }));
    if (!items.length) {
      folderList.innerHTML = "<li>아직 고른 파일이 없습니다.</li>";
      return;
    }
    for (const item of items) {
      const li = document.createElement("li");
      li.innerHTML = `<span>${item.label}</span>`;
      if (!item.demo) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = "빼기";
        btn.addEventListener("click", () => {
          state.folders = state.folders.filter((folder) => folder.id !== item.id);
          state.browserEntries = state.browserEntries.filter((entry) => entry.folderId !== item.id);
          renderFolders();
        });
        li.appendChild(btn);
      }
      folderList.appendChild(li);
    }
  }

  function fileKey(file) {
    return file.path;
  }

  function recommendKeepers(strategy) {
    state.keepers.clear();
    for (const group of state.groups) {
      const files = [...group.files];
      files.sort((a, b) => {
        if (strategy === "newest") return b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path, "ko");
        if (strategy === "oldest") return a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path, "ko");
        return a.path.length - b.path.length || a.path.localeCompare(b.path, "ko");
      });
      state.keepers.set(group.id, files[0].path);
    }
  }

  function applyAutoSelect(strategy) {
    if (!state.groups.length) return;
    recommendKeepers(strategy);
    state.selected.clear();
    for (const group of state.groups) {
      const keeper = state.keepers.get(group.id);
      for (const file of group.files) {
        if (file.path !== keeper) state.selected.add(file.path);
      }
    }
    renderGroups();
  }

  function selectedBytes() {
    let total = 0;
    for (const group of state.groups) {
      for (const file of group.files) {
        if (state.selected.has(file.path)) total += file.size;
      }
    }
    return total;
  }

  function updateStats() {
    const result = state.result || { filesScanned: 0, groupCount: 0, wastedBytes: 0 };
    $("statFiles").textContent = String(result.filesScanned || 0);
    $("statGroups").textContent = String(result.groupCount || 0);
    $("statWasted").textContent = formatBytes(result.wastedBytes || 0);
    $("statSelected").textContent = `${state.selected.size}개 · ${formatBytes(selectedBytes())}`;
    $("trashBtn").disabled = state.selected.size === 0;
  }

  function renderGroups() {
    const hasGroups = state.groups.length > 0;
    $("emptyState").hidden = hasGroups;
    groupList.innerHTML = "";
    for (const group of state.groups) {
      const keeper = state.keepers.get(group.id);
      const card = document.createElement("article");
      card.className = "group";
      card.innerHTML = `
        <header>
          <div>
            <strong>${group.count}개 같은 파일</strong>
            <div class="path">${formatBytes(group.size)} · 정리하면 ${formatBytes(group.wasted)} 확보</div>
          </div>
          <small>${group.hash.slice(0, 12)}</small>
        </header>
      `;
      for (const file of group.files) {
        const row = document.createElement("label");
        row.className = `file-row${state.activePath === file.path ? " active" : ""}`;
        row.innerHTML = `
          <input type="checkbox" ${state.selected.has(file.path) ? "checked" : ""} />
          <div>
            <div>${file.name} ${file.path === keeper ? '<span class="badge">남김</span>' : ""}</div>
            <div class="path">${file.path}</div>
          </div>
          <div>${formatDate(file.mtimeMs)}</div>
        `;
        const checkbox = row.querySelector("input");
        checkbox.addEventListener("click", (event) => event.stopPropagation());
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) {
            const selectedInGroup = group.files.filter((item) => item.path === file.path || state.selected.has(item.path));
            if (selectedInGroup.length >= group.files.length) {
              checkbox.checked = false;
              alert("묶음마다 파일 하나는 남겨 두어야 합니다.");
              return;
            }
            state.selected.add(file.path);
          } else {
            state.selected.delete(file.path);
          }
          updateStats();
        });
        row.addEventListener("click", () => showPreview(file));
        card.appendChild(row);
      }
      groupList.appendChild(card);
    }
    updateStats();
  }

  async function showPreview(file) {
    state.activePath = file.path;
    renderGroups();
    const box = $("previewBox");
    const meta = $("previewMeta");
    meta.innerHTML = `
      <div><dt>이름</dt><dd>${file.name}</dd></div>
      <div><dt>경로</dt><dd>${file.path}</dd></div>
      <div><dt>크기</dt><dd>${formatBytes(file.size)}</dd></div>
      <div><dt>수정한 날짜</dt><dd>${formatDate(file.mtimeMs)}</dd></div>
    `;

    const image = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name);
    if (!image) {
      box.innerHTML = "<p>이 파일은 사진 미리 보기를 지원하지 않습니다.</p>";
      return;
    }

    let src = "";
    if (file.previewUrl) src = file.previewUrl;
    else if (file.blob) src = URL.createObjectURL(file.blob);
    else if (state.localScan) src = `./api/preview?path=${encodeURIComponent(file.path)}`;
    else if (state.demo) src = `./demo/${file.path}`;

    if (!src) {
      box.innerHTML = "<p>미리 보기를 불러올 수 없습니다.</p>";
      return;
    }
    box.innerHTML = `<img alt="${file.name}" src="${src}" />`;
  }

  function attachBlobs(result) {
    const byPath = new Map(state.browserEntries.map((entry) => [entry.path, entry]));
    for (const group of result.groups) {
      for (const file of group.files) {
        const entry = byPath.get(file.path);
        if (entry) {
          file.blob = entry.blob;
          file.handle = entry.handle;
        }
        if (state.demo) file.previewUrl = `./demo/${file.path}`;
      }
    }
    return result;
  }

  function clearPreview() {
    state.activePath = "";
    $("previewBox").innerHTML = "<p>목록에서 파일을 누르면 여기에 표시됩니다.</p>";
    $("previewMeta").innerHTML = "";
  }

  function showResult(result) {
    state.result = attachBlobs(result);
    state.groups = result.groups;
    state.selected.clear();
    clearPreview();
    recommendKeepers("newest");
    applyAutoSelect("newest");
    setProgress(false);
    if (window.matchMedia("(max-width: 640px)").matches) {
      $("stats").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  async function hashBrowserFile(entry, full) {
    if (full) return TwinHash.hashBlob(entry.blob);
    return TwinHash.partialHash(entry.blob);
  }

  async function scanBrowser(entries, opts, signal, onProgress) {
    const started = Date.now();
    const files = entries.filter((entry) => {
      if (!opts.recursive && entry.path.split("/").length > 2) return false;
      if (!opts.includeEmpty && entry.size === 0) return false;
      if (entry.size < opts.minSize) return false;
      if (!opts.includeHidden && entry.path.split("/").some((part) => part.startsWith("."))) return false;
      if (!matchesType(entry.name, opts.type)) return false;
      return true;
    });

    onProgress({ phase: "scan", scanned: files.length, current: "" });
    const bySize = groupBy(files, (file) => file.size).filter((group) => group.length > 1);
    const candidates = bySize.flat();
    let hashed = 0;
    for (const file of candidates) {
      if (signal.aborted) throw cancelError();
      while (state.paused) await new Promise((resolve) => setTimeout(resolve, 120));
      file.partial = await hashBrowserFile(file, false);
      hashed += 1;
      onProgress({ phase: "partial", scanned: files.length, candidates: candidates.length, hashed, current: file.path });
    }

    const partialGroups = groupBy(
      candidates.filter((file) => file.partial),
      (file) => `${file.size}:${file.partial}`
    ).filter((group) => group.length > 1);
    const fullCandidates = partialGroups.flat();
    hashed = 0;
    for (const file of fullCandidates) {
      if (signal.aborted) throw cancelError();
      while (state.paused) await new Promise((resolve) => setTimeout(resolve, 120));
      file.hash = file.size <= 128 * 1024 ? file.partial : await hashBrowserFile(file, true);
      hashed += 1;
      onProgress({ phase: "hash", scanned: files.length, candidates: fullCandidates.length, hashed, current: file.path });
    }

    const groups = groupBy(
      fullCandidates.filter((file) => file.hash),
      (file) => `${file.size}:${file.hash}`
    )
      .filter((group) => group.length > 1)
      .map((group, index) => {
        const sorted = [...group].sort((a, b) => a.path.localeCompare(b.path, "ko"));
        return {
          id: `g${index + 1}`,
          hash: sorted[0].hash,
          size: sorted[0].size,
          count: sorted.length,
          wasted: sorted[0].size * (sorted.length - 1),
          files: sorted.map((file) => ({
            path: file.path,
            name: file.name,
            size: file.size,
            mtimeMs: file.mtimeMs,
            ext: file.ext,
            blob: file.blob,
            handle: file.handle,
          })),
        };
      })
      .sort((a, b) => b.wasted - a.wasted || b.count - a.count);

    return {
      filesScanned: files.length,
      groupCount: groups.length,
      duplicateFiles: groups.reduce((sum, group) => sum + group.count, 0),
      wastedBytes: groups.reduce((sum, group) => sum + group.wasted, 0),
      elapsedMs: Date.now() - started,
      groups,
      errors: [],
    };
  }

  function groupBy(items, keyFn) {
    const map = new Map();
    for (const item of items) {
      const key = keyFn(item);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(item);
    }
    return [...map.values()];
  }

  function matchesType(name, type) {
    const ext = `.${name.split(".").pop()}`.toLowerCase();
    const map = {
      image: [".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg", ".heic"],
      video: [".mp4", ".mov", ".mkv", ".avi", ".webm"],
      audio: [".mp3", ".wav", ".flac", ".aac", ".ogg", ".m4a"],
      document: [".pdf", ".doc", ".docx", ".hwp", ".hwpx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".csv"],
      archive: [".zip", ".rar", ".7z", ".tar", ".gz"],
    };
    return type === "all" || (map[type] || []).includes(ext);
  }

  function cancelError() {
    const error = new Error("검사가 취소되었습니다.");
    error.code = "CANCELLED";
    return error;
  }

  async function walkDirectory(handle, prefix, recursive, bucket) {
    for await (const [name, child] of handle.entries()) {
      const path = `${prefix}/${name}`;
      if (child.kind === "directory") {
        if (recursive) await walkDirectory(child, path, recursive, bucket);
      } else {
        const blob = await child.getFile();
        bucket.push({
          path,
          name,
          size: blob.size,
          mtimeMs: blob.lastModified,
          ext: name.includes(".") ? `.${name.split(".").pop()}`.toLowerCase() : "",
          blob,
          handle: child,
        });
      }
    }
  }

  async function loadDemoEntries() {
    if (window.TWIN_DEMO) {
      return window.TWIN_DEMO.map((item) => {
        const binary = atob(item.base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: item.type || "application/octet-stream" });
        const name = item.path.split("/").pop();
        return {
          path: item.path,
          name,
          size: blob.size,
          mtimeMs: Date.now(),
          ext: name.includes(".") ? `.${name.split(".").pop()}`.toLowerCase() : "",
          blob,
        };
      });
    }
    const manifest = await fetch("./demo-manifest.json").then((res) => res.json());
    const entries = [];
    for (const item of manifest) {
      const blob = await fetch(`./demo/${item.path}`).then((res) => res.blob());
      const name = item.path.split("/").pop();
      entries.push({
        path: item.path,
        name,
        size: blob.size,
        mtimeMs: Date.now(),
        ext: name.includes(".") ? `.${name.split(".").pop()}`.toLowerCase() : "",
        blob,
      });
    }
    return entries;
  }

  async function startScan() {
    if (state.scanning) return;
    const opts = options();
    state.abort = new AbortController();
    state.scanning = true;
    state.paused = false;
    $("scanBtn").disabled = true;
    $("pauseBtn").disabled = false;
    $("cancelBtn").disabled = false;
    setProgress(true, "검사를 시작합니다", 0.05);

    try {
      let result;
      if (state.localScan && state.folders.some((folder) => folder.kind === "path") && !state.demo) {
        result = await scanOnServer(state.folders.filter((folder) => folder.kind === "path").map((folder) => folder.path), opts);
      } else {
        let entries = state.browserEntries;
        if (state.demo) entries = await loadDemoEntries();
        if (!entries.length) {
          alert("검사할 폴더를 먼저 선택하세요.");
          return;
        }
        result = await scanBrowser(entries, opts, state.abort.signal, onScanProgress);
      }
      showResult(result);
    } catch (error) {
      setProgress(true, error.message, 0);
      if (error.code !== "CANCELLED") alert(error.message);
    } finally {
      state.scanning = false;
      $("scanBtn").disabled = false;
      $("pauseBtn").disabled = true;
      $("cancelBtn").disabled = true;
      $("pauseBtn").textContent = "일시정지";
    }
  }

  function onScanProgress(progress) {
    if (progress.phase === "scan") {
      setProgress(true, `파일 ${progress.scanned}개 찾는 중`, 0.2);
    } else if (progress.phase === "partial") {
      const ratio = progress.candidates ? progress.hashed / progress.candidates : 1;
      setProgress(true, `빠른 비교 ${progress.hashed}/${progress.candidates}`, 0.2 + ratio * 0.35);
    } else {
      const ratio = progress.candidates ? progress.hashed / progress.candidates : 1;
      setProgress(true, `내용 확인 ${progress.hashed}/${progress.candidates}`, 0.55 + ratio * 0.4);
    }
  }

  async function scanOnServer(paths, opts) {
    const response = await fetch("./api/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths, options: opts }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({ error: "검사를 시작하지 못했습니다." }));
      throw new Error(data.error);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let result = null;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop();
      for (const part of parts) {
        const event = /event: (.+)/.exec(part)?.[1];
        const data = JSON.parse(/data: (.+)/.exec(part)?.[1] || "{}");
        if (event === "progress") onScanProgress(data);
        if (event === "done") result = data;
        if (event === "error") {
          const error = new Error(data.error);
          if (data.cancelled) error.code = "CANCELLED";
          throw error;
        }
      }
    }
    if (!result) throw new Error("검사 결과를 받지 못했습니다.");
    return result;
  }

  function addBrowserFiles(files, label) {
    if (!files.length) return;
    state.demo = false;
    const id = `pick-${Date.now()}`;
    state.folders.push({ id, kind: "browser", label });
    for (const file of files) {
      const relative = file.webkitRelativePath || file.name;
      state.browserEntries.push({
        folderId: id,
        path: `${label}/${relative}`,
        name: file.name,
        size: file.size,
        mtimeMs: file.lastModified,
        blob: file,
      });
    }
    renderFolders();
  }

  async function pickFolder() {
    state.demo = false;
    if (!isAndroid && window.showDirectoryPicker) {
      const handle = await window.showDirectoryPicker({ mode: "readwrite" }).catch(() => null);
      if (!handle) return;
      const id = `dir-${Date.now()}`;
      const entries = [];
      await walkDirectory(handle, handle.name, $("optRecursive").checked, entries);
      entries.forEach((entry) => {
        entry.folderId = id;
      });
      state.folders.push({ id, kind: "browser", label: handle.name });
      state.browserEntries.push(...entries);
      renderFolders();
    }
  }

  $("fileInput").addEventListener("change", (event) => {
    const files = [...event.target.files];
    addBrowserFiles(files, `선택한 파일 ${state.folders.length + 1}`);
    event.target.value = "";
  });

  $("dirInput").addEventListener("change", (event) => {
    const files = [...event.target.files];
    if (!files.length) {
      alert("이 휴대폰에서는 폴더 선택이 제한될 수 있습니다. 파일 선택으로 사진과 문서를 골라 주세요.");
      return;
    }
    const rootName = files[0].webkitRelativePath.split("/")[0] || "선택한 폴더";
    addBrowserFiles(files, rootName);
    event.target.value = "";
  });

  $("pickFolderLabel").addEventListener("click", (event) => {
    if (!isAndroid && window.showDirectoryPicker) {
      event.preventDefault();
      pickFolder().catch((error) => alert(error.message));
    }
  });

  $("pathForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const value = $("pathInput").value.trim();
    if (!value) return;
    state.demo = false;
    state.folders.push({ id: `path-${Date.now()}`, kind: "path", label: value, path: value });
    $("pathInput").value = "";
    renderFolders();
  });

  $("demoBtn").addEventListener("click", () => {
    state.demo = true;
    state.folders = [];
    state.browserEntries = [];
    $("optMinSize").value = "0";
    renderFolders();
  });
  $("scanBtn").addEventListener("click", startScan);
  $("scanBtnMobile").addEventListener("click", startScan);
  $("pauseBtn").addEventListener("click", async () => {
    if (!state.scanning) return;
    if (state.localScan && !state.demo) {
      await fetch(state.paused ? "./api/scan/resume" : "./api/scan/pause", { method: "POST" });
    }
    state.paused = !state.paused;
    $("pauseBtn").textContent = state.paused ? "이어하기" : "일시정지";
  });
  $("cancelBtn").addEventListener("click", async () => {
    state.abort?.abort();
    if (state.localScan) await fetch("./api/scan/cancel", { method: "POST" });
  });
  $("keepNewestBtn").addEventListener("click", () => applyAutoSelect("newest"));
  $("keepOldestBtn").addEventListener("click", () => applyAutoSelect("oldest"));
  $("keepShortBtn").addEventListener("click", () => applyAutoSelect("short"));
  $("clearSelBtn").addEventListener("click", () => {
    state.selected.clear();
    renderGroups();
  });
  $("exportBtn").addEventListener("click", () => {
    if (!state.groups.length) return;
    const rows = [["group", "hash", "size", "path", "selected"]];
    for (const group of state.groups) {
      for (const file of group.files) {
        rows.push([group.id, group.hash, group.size, file.path, state.selected.has(file.path) ? "yes" : "no"]);
      }
    }
    const csv = rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n");
    downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), "twin-scan-duplicates.csv");
  });

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  $("trashBtn").addEventListener("click", async () => {
    const dialog = $("confirmDialog");
    $("confirmText").textContent = `${state.selected.size}개 파일을 정리합니다. 묶음마다 파일 하나는 그대로 남습니다.`;
    const choice = await new Promise((resolve) => {
      dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true });
      dialog.showModal();
    });
    if (choice !== "ok") return;

    const paths = [...state.selected];
    try {
      if (state.localScan && !state.demo && state.folders.some((folder) => folder.kind === "path")) {
        const response = await fetch("./api/trash", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paths }),
        });
        const data = await response.json();
        if (data.failed?.length) alert(`${data.failed.length}개 파일은 옮기지 못했습니다.`);
      } else {
        let removed = 0;
        for (const group of state.groups) {
          for (const file of group.files) {
            if (!state.selected.has(file.path) || !file.handle?.remove) continue;
            await file.handle.remove();
            removed += 1;
          }
        }
        if (!removed) {
          const list = $("manualList");
          list.innerHTML = "";
          for (const group of state.groups) {
            for (const file of group.files) {
              if (!state.selected.has(file.path)) continue;
              const item = document.createElement("li");
              item.textContent = file.path;
              list.appendChild(item);
            }
          }
          $("manualDialog").showModal();
          return;
        }
      }
      state.groups = state.groups
        .map((group) => ({
          ...group,
          files: group.files.filter((file) => !state.selected.has(file.path)),
        }))
        .filter((group) => group.files.length > 1)
        .map((group) => ({
          ...group,
          count: group.files.length,
          wasted: group.size * (group.files.length - 1),
        }));
      state.selected.clear();
      if (state.result) {
        state.result.groups = state.groups;
        state.result.groupCount = state.groups.length;
        state.result.wastedBytes = state.groups.reduce((sum, group) => sum + group.wasted, 0);
      }
      renderGroups();
    } catch (error) {
      alert(error.message);
    }
  });

  $("themeBtn").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next === "light" ? "" : "dark";
    $("themeBtn").textContent = next === "dark" ? "밝게" : "어둡게";
  });

  async function boot() {
    renderFolders();
    updateStats();
    try {
      const health = await fetch("./api/health").then((res) => res.json());
      state.localScan = Boolean(health.localScan);
    } catch {
      state.localScan = false;
    }
    if (state.localScan && !isAndroid) {
      $("pathForm").hidden = false;
      $("modeHint").textContent = "파일을 고르거나 경로를 입력한 뒤 검사를 시작하세요.";
    } else if (isAndroid) {
      $("modeHint").textContent = "안드로이드에서는 파일 선택을 누른 뒤 사진, 다운로드, 문서 폴더에서 파일을 고르세요. 파일은 휴대폰 안에서만 비교됩니다.";
    } else {
      $("modeHint").textContent = "파일이나 폴더를 선택하면 내용이 이 기기 안에서만 비교됩니다.";
    }
    if ($("sourceLink")) {
      const zip = await fetch("./twin-scan-source.zip", { method: "HEAD" }).catch(() => null);
      $("sourceLink").hidden = !(zip && zip.ok);
    }
  }

  boot();
})();
