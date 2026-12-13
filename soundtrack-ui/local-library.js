'use strict';

const localAudioExtension = /\.(mp3|flac|wav|m4a|aac|ogg|oga|opus|webm|mp4)$/i;
let importingLocalMusic = false;

function localLibraryStatus(message) {
  const status = $('#localLibraryStatus');
  status.textContent = message;
  status.hidden = activePane !== 'local' || !message;
}

async function refreshLocalLibrary() {
  const response = await fetch('/api/local/tracks');
  if (!response.ok) throw new Error('本地音乐暂时无法读取');
  libraryData.local = applyLocalOrder(await response.json());
  if (activePane === 'local') renderLibrary('local');
}

function openLocalLibrary() {
  renderLibrary('local');
  refreshLocalLibrary().catch(error => localLibraryStatus(error.message));
}

async function filesInEntry(entry, files) {
  if (entry.isFile) {
    if (localAudioExtension.test(entry.name)) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      files.push(file);
    }
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await filesInEntry(child, files);
    }
  }
}

async function importLocalMusic(getFiles) {
  if (importingLocalMusic) { toast('正在添加本地音乐，请稍候'); return; }
  importingLocalMusic = true;
  $('#chooseLocalFiles').disabled = $('#chooseLocalFolder').disabled = true;
  renderLibrary('local');
  $('#libraryView').scrollTop = 0;
  localLibraryStatus('正在查找音频文件…');
  try {
    const files = (await getFiles()).filter(file => localAudioExtension.test(file.name));
    let successful = 0;
    let failed = 0;
    let next = 0;
    const importBatch = async () => {
      while (next < files.length) {
        const file = files[next++];
        const body = new FormData();
        body.append('audio', file, file.name);
        try {
          const response = await fetch('/api/local/import', { method: 'POST', body });
          if (response.ok) successful++;
          else failed++;
        } catch { failed++; }
        localLibraryStatus(`正在添加本地音频 ${successful + failed} / ${files.length}…`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, files.length) }, importBatch));
    await refreshLocalLibrary();
    localLibraryStatus(files.length ? `已添加 ${successful} 首${failed ? `，${failed} 个文件添加失败` : ''}。` : '这里没有找到支持的音频文件。');
  } catch {
    localLibraryStatus('本地音乐导入中断，请检查文件或文件夹能否读取，再试一次。');
  } finally {
    importingLocalMusic = false;
    $('#chooseLocalFiles').disabled = $('#chooseLocalFolder').disabled = false;
  }
}

async function collectCompletedDownload(id, button) {
  button.disabled = true;
  try {
    const response = await fetch(`/api/local/download/${encodeURIComponent(id)}`, { method: 'POST' });
    if (!response.ok) throw new Error('Download is unavailable');
    openPlaylistPicker(await response.json());
    if (activePane === 'local') refreshLocalLibrary().catch(error => localLibraryStatus(error.message));
  } catch { toast('已下载的文件暂不可用'); }
  finally { button.disabled = false; }
}

function initLocalLibrary() {
  const files = $('#localFilesInput');
  const folder = $('#localFolderInput');
  files.accept = '.mp3,.flac,.wav,.m4a,.aac,.ogg,.oga,.opus,.webm,.mp4';
  $('#chooseLocalFiles').onclick = () => files.click();
  $('#chooseLocalFolder').onclick = () => folder.click();
  for (const input of [files, folder]) input.onchange = () => {
    const picked = Array.from(input.files);
    input.value = '';
    if (picked.length) importLocalMusic(() => picked);
  };

  const indicator = $('#localDropIndicator');
  const droppingFiles = event => event.dataTransfer?.types.includes('Files') && !document.querySelector('dialog[open]');
  document.addEventListener('dragover', event => {
    if (!droppingFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    indicator.hidden = false;
  });
  document.addEventListener('dragleave', event => {
    if (!event.relatedTarget) indicator.hidden = true;
  });
  document.addEventListener('drop', event => {
    if (!droppingFiles(event)) return;
    event.preventDefault();
    indicator.hidden = true;
    const entries = Array.from(event.dataTransfer.items, item => item.getAsEntry?.() || item.webkitGetAsEntry?.()).filter(Boolean);
    const direct = Array.from(event.dataTransfer.files);
    importLocalMusic(async () => {
      if (!entries.length) return direct;
      const found = [];
      for (const entry of entries) await filesInEntry(entry, found);
      return found;
    });
  });
}
