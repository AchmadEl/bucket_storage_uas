let activeBucket = null;
let activeFolder = "";

const statTotalBuckets = document.getElementById("statTotalBuckets");
const statTotalObjects = document.getElementById("statTotalObjects");
const statTotalSize = document.getElementById("statTotalSize");

const bucketsView = document.getElementById("bucketsView");
const explorerView = document.getElementById("explorerView");
const bucketGrid = document.getElementById("bucketGrid");
const explorerTableBody = document.getElementById("explorerTableBody");
const breadcrumbBar = document.getElementById("breadcrumbBar");

const searchSection = document.getElementById("searchSection");
const searchResultsBody = document.getElementById("searchResultsBody");
const searchCount = document.getElementById("searchCount");
const globalSearchInput = document.getElementById("globalSearchInput");
const clearSearchBtn = document.getElementById("clearSearchBtn");

const dropZone = document.getElementById("dropZone");
const fileInput = document.getElementById("fileInput");

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatBytes(bytes) {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, idx)).toFixed(2)} ${units[idx]}`;
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.remove("hidden");
  setTimeout(() => toast.classList.add("hidden"), 3000);
}

async function loadStatsAndBuckets() {
  const res = await fetch("/api/stats");
  const data = await res.json();

  statTotalBuckets.textContent = data.totalBuckets;
  statTotalObjects.textContent = `${data.totalObjects} File`;
  statTotalSize.textContent = formatBytes(data.totalSizeBytes);

  if (data.buckets.length === 0) {
    bucketGrid.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1;">Belum ada bucket tersedia. Silakan buat bucket baru di atas.</div>`;
    return;
  }

  bucketGrid.innerHTML = data.buckets
    .map((b) => {
      const name = escapeHtml(b.name);
      return `
      <div class="bucket-card">
        <div>
          <div class="bucket-title" data-action="open" data-bucket="${escapeHtml(b.name)}">${name}</div>
          <div class="bucket-meta">
            <span>Objek: <strong>${b.objectCount}</strong></span>
            <span>Kapasitas: <strong>${formatBytes(b.sizeBytes)}</strong></span>
          </div>
        </div>
        <div class="bucket-actions">
          <button class="btn-primary btn-small" data-action="open" data-bucket="${escapeHtml(b.name)}">Buka Bucket</button>
          <button class="btn-danger" data-action="delete" data-bucket="${escapeHtml(b.name)}">Hapus</button>
        </div>
      </div>
    `;
    })
    .join("");
}

bucketGrid.addEventListener("click", (event) => {
  const control = event.target.closest("[data-action]");
  if (!control) return;

  const bucketName = control.dataset.bucket;
  if (control.dataset.action === "open") {
    openBucket(bucketName);
  } else if (control.dataset.action === "delete") {
    deleteBucket(bucketName);
  }
});

document.getElementById("createBucketForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("newBucketName");
  const name = input.value.trim();
  if (!name) return;

  const res = await fetch("/api/buckets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name })
  });
  const data = await res.json();

  if (!res.ok) {
    showToast(data.error || "Gagal membuat bucket.");
    return;
  }

  input.value = "";
  showToast(`Bucket ${data.name} berhasil dibuat.`);
  await loadStatsAndBuckets();
});

async function deleteBucket(bucketName) {
  const confirmed = confirm(`Yakin ingin menghapus bucket "${bucketName}" beserta seluruh isinya?`);
  if (!confirmed) return;

  const res = await fetch(`/api/buckets/${encodeURIComponent(bucketName)}`, {
    method: "DELETE"
  });
  const data = await res.json();

  if (!res.ok) {
    showToast(data.error || "Gagal menghapus bucket.");
    return;
  }

  showToast(`Bucket ${bucketName} berhasil dihapus.`);
  await loadStatsAndBuckets();
}

async function openBucket(bucketName, folderPath = "") {
  activeBucket = bucketName;
  activeFolder = folderPath;

  bucketsView.classList.add("hidden");
  explorerView.classList.remove("hidden");

  renderBreadcrumb();
  await loadFolderItems();
}

function renderBreadcrumb() {
  const parts = activeFolder ? activeFolder.split("/") : [];
  let html = `<span data-breadcrumb-action="open" data-folder="">${escapeHtml(activeBucket)}</span>`;
  let accumulated = "";

  parts.forEach((part) => {
    accumulated = accumulated ? `${accumulated}/${part}` : part;
    html += ` / <span data-breadcrumb-action="open" data-folder="${escapeHtml(accumulated)}">${escapeHtml(part)}</span>`;
  });

  breadcrumbBar.innerHTML = html;
}

breadcrumbBar.addEventListener("click", (event) => {
  const control = event.target.closest("[data-breadcrumb-action]");
  if (!control || !activeBucket) return;
  openBucket(activeBucket, control.dataset.folder || "");
});

async function loadFolderItems() {
  const res = await fetch(
    `/api/buckets/${encodeURIComponent(activeBucket)}/items?folder=${encodeURIComponent(activeFolder)}`
  );
  const data = await res.json();

  if (!res.ok) {
    showToast(data.error || "Gagal memuat isi folder.");
    return;
  }

  const rows = [];

  data.folders.forEach((f) => {
    rows.push(`
      <tr>
        <td><span class="item-link" data-action="open-folder" data-folder="${escapeHtml(f.path)}">${escapeHtml(f.name)}</span></td>
        <td><span class="badge badge-folder">FOLDER</span></td>
        <td>${f.objectCount} File</td>
        <td>Direktori</td>
        <td>
          <button class="btn-secondary btn-small" data-action="open-folder" data-folder="${escapeHtml(f.path)}">Buka</button>
          <button class="btn-danger" data-action="delete-folder" data-folder="${escapeHtml(f.path)}">Hapus</button>
        </td>
      </tr>
    `);
  });

  data.files.forEach((file) => {
    const dateText = new Date(file.uploadedAt).toLocaleString("id-ID");
    const downloadUrl = `/api/buckets/${encodeURIComponent(activeBucket)}/download?filePath=${encodeURIComponent(file.path)}`;
    rows.push(`
      <tr>
        <td><strong>${escapeHtml(file.name)}</strong></td>
        <td><span class="badge">${escapeHtml(file.extension)}</span></td>
        <td>${formatBytes(file.sizeBytes)}</td>
        <td>${escapeHtml(dateText)}</td>
        <td>
          <a href="${downloadUrl}" class="btn-secondary btn-small" style="text-decoration:none;">Unduh</a>
          <button class="btn-danger" data-action="delete-file" data-file="${escapeHtml(file.path)}">Hapus</button>
        </td>
      </tr>
    `);
  });

  if (rows.length === 0) {
    explorerTableBody.innerHTML = `<tr><td colspan="5" class="empty-state">Folder ini masih kosong. Buat folder baru atau unggah dokumen di atas.</td></tr>`;
  } else {
    explorerTableBody.innerHTML = rows.join("");
  }
}

explorerTableBody.addEventListener("click", (event) => {
  const control = event.target.closest("[data-action]");
  if (!control) return;

  if (control.dataset.action === "open-folder") {
    openBucket(activeBucket, control.dataset.folder);
  } else if (control.dataset.action === "delete-folder") {
    deleteFolder(control.dataset.folder);
  } else if (control.dataset.action === "delete-file") {
    deleteFile(control.dataset.file);
  }
});

document.getElementById("backToBucketsBtn").addEventListener("click", async () => {
  activeBucket = null;
  activeFolder = "";
  explorerView.classList.add("hidden");
  bucketsView.classList.remove("hidden");
  await loadStatsAndBuckets();
});

document.getElementById("createFolderForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("newFolderName");
  const folderName = input.value.trim();
  if (!folderName || !activeBucket) return;

  const res = await fetch(`/api/buckets/${encodeURIComponent(activeBucket)}/folders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parentFolder: activeFolder, folderName })
  });
  const data = await res.json();

  if (!res.ok) {
    showToast(data.error || "Gagal membuat folder.");
    return;
  }

  input.value = "";
  showToast(`Folder "${folderName}" berhasil dibuat.`);
  await loadFolderItems();
});

async function deleteFolder(folderPath) {
  if (!confirm(`Hapus folder "${folderPath}" beserta isinya?`)) return;

  const res = await fetch(`/api/buckets/${encodeURIComponent(activeBucket)}/folders`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folderPath })
  });
  const data = await res.json();

  if (!res.ok) {
    showToast(data.error || "Gagal menghapus folder.");
    return;
  }

  showToast("Folder berhasil dihapus.");
  await loadFolderItems();
  await loadStatsAndBuckets();
}

async function uploadFiles(fileList) {
  if (!activeBucket || !fileList || fileList.length === 0) return;

  const formData = new FormData();
  for (const file of fileList) {
    formData.append("files", file);
  }

  const res = await fetch(
    `/api/buckets/${encodeURIComponent(activeBucket)}/upload?folder=${encodeURIComponent(activeFolder)}`,
    {
      method: "POST",
      body: formData
    }
  );
  const data = await res.json();

  if (!res.ok) {
    showToast(data.error || "Gagal mengunggah file.");
    return;
  }

  showToast(data.message);
  await loadFolderItems();
  await loadStatsAndBuckets();
}

document.getElementById("selectFileBtn").addEventListener("click", () => {
  fileInput.click();
});

fileInput.addEventListener("change", async (e) => {
  await uploadFiles(e.target.files);
  fileInput.value = "";
});

dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZone.classList.add("dragover");
});

dropZone.addEventListener("dragleave", () => {
  dropZone.classList.remove("dragover");
});

dropZone.addEventListener("drop", async (e) => {
  e.preventDefault();
  dropZone.classList.remove("dragover");
  await uploadFiles(e.dataTransfer.files);
});

async function deleteFile(filePath) {
  if (!confirm(`Hapus dokumen "${filePath}"?`)) return;

  const res = await fetch(`/api/buckets/${encodeURIComponent(activeBucket)}/files`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filePath })
  });
  const data = await res.json();

  if (!res.ok) {
    showToast(data.error || "Gagal menghapus file.");
    return;
  }

  showToast("Dokumen berhasil dihapus.");
  await loadFolderItems();
  await loadStatsAndBuckets();
}

let searchTimer = null;
globalSearchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const query = globalSearchInput.value.trim();

  if (!query) {
    searchSection.classList.add("hidden");
    clearSearchBtn.classList.add("hidden");
    return;
  }

  clearSearchBtn.classList.remove("hidden");
  searchTimer = setTimeout(async () => {
    const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    const data = await res.json();

    searchSection.classList.remove("hidden");
    searchCount.textContent = data.results.length;

    if (data.results.length === 0) {
      searchResultsBody.innerHTML = `<tr><td colspan="6" class="empty-state">Tidak ditemukan dokumen dengan kata kunci "${escapeHtml(query)}".</td></tr>`;
      return;
    }

    searchResultsBody.innerHTML = data.results
      .map((item) => {
        const downloadUrl = `/api/buckets/${encodeURIComponent(item.bucket)}/download?filePath=${encodeURIComponent(item.filePath)}`;
        return `
          <tr>
            <td><strong>${escapeHtml(item.name)}</strong></td>
            <td><span class="badge">${escapeHtml(item.bucket)}</span></td>
            <td>${escapeHtml(item.folder)}</td>
            <td>${escapeHtml(item.extension)}</td>
            <td>${formatBytes(item.sizeBytes)}</td>
            <td>
              <a href="${downloadUrl}" class="btn-secondary btn-small" style="text-decoration:none;">Unduh</a>
            </td>
          </tr>
        `;
      })
      .join("");
  }, 250);
});

clearSearchBtn.addEventListener("click", () => {
  globalSearchInput.value = "";
  searchSection.classList.add("hidden");
  clearSearchBtn.classList.add("hidden");
});

loadStatsAndBuckets();
